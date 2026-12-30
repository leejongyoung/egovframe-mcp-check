import type { SpringVersionCheck } from "../shared/archCheck.js"
import { resolvePlaceholders, type MavenCoordinate } from "./mavenPom.js"

// 공개 spring-boot-dependencies의 비교값입니다. eGovFrame 실행환경 그래프와 독립적으로 사용합니다.
const baselines: Record<string, Record<"boot" | "framework" | "security" | "integration" | "batch", string>> = {
	"4.1.4": { boot: "4.1.4", framework: "7.0.12", security: "7.1.4", integration: "7.1.4", batch: "6.0.7" },
	"4.2.1": { boot: "4.2.1", framework: "7.1.1", security: "7.2.1", integration: "7.2.1", batch: "6.1.1" },
}
const common = { jackson: "3.1.9", servlet: "6.1.0", hibernate: "7.4.18.Final" }
const propertyNames = {
	framework: "spring-framework.version", security: "spring-security.version", integration: "spring-integration.version",
	batch: "spring-batch.version", jackson: "jackson-bom.version", servlet: "jakarta-servlet.version", hibernate: "hibernate.version",
}

type Family = "boot" | keyof typeof propertyNames
const bootGroup = "org.springframework.boot"
const frameworkGroup = "org.springframework"

function familyOf({ groupId, artifactId }: MavenCoordinate): Family | undefined {
	if (groupId === bootGroup && /^spring-boot(?:-|$)/.test(artifactId)) return "boot"
	if (groupId === frameworkGroup && /^spring-(?:aop|aspects|beans|context(?:-support)?|core|expression|instrument|jdbc|jms|messaging|orm|oxm|r2dbc|test|tx|web|webflux|webmvc|websocket)$/.test(artifactId)) return "framework"
	if (groupId === "org.springframework.security" && artifactId.startsWith("spring-security-")) return "security"
	if (groupId === "org.springframework.integration" && artifactId.startsWith("spring-integration-")) return "integration"
	if (groupId === "org.springframework.batch" && artifactId.startsWith("spring-batch-")) return "batch"
	if (groupId === "tools.jackson.core" && ["jackson-core", "jackson-databind"].includes(artifactId)) return "jackson"
	if (groupId === "jakarta.servlet" && artifactId === "jakarta.servlet-api") return "servlet"
	if (groupId === "org.hibernate.orm" && artifactId === "hibernate-core") return "hibernate"
}

interface SpringInput {
	dependencies: (MavenCoordinate & { versionOrigin: string })[]
	properties: Record<string, string>
	platforms: MavenCoordinate[]
	parent?: MavenCoordinate
	bootPlugin?: string
	dependencyManagementPlugin?: boolean
}

/** 외부 POM이나 Gradle을 실행하지 않고 선언과 비교 기준을 분리합니다. */
export function checkSpringVersions(input: SpringInput): SpringVersionCheck | undefined {
	const { properties, parent, platforms, dependencies } = input
	const resolve = (value: string) => resolvePlaceholders(value, properties).trim()
	const bootParent = parent?.groupId === bootGroup && ["spring-boot-starter-parent", "spring-boot-dependencies"].includes(parent.artifactId)
	const bootVersions: string[] = []
	const frameworkImports: string[] = []
	for (const platform of platforms) {
		const group = resolve(platform.groupId)
		const artifact = resolve(platform.artifactId)
		if (group === bootGroup && artifact === "spring-boot-dependencies") bootVersions.push(resolve(platform.version ?? ""))
		if (group === frameworkGroup && artifact === "spring-framework-bom") frameworkImports.push(resolve(platform.version ?? ""))
	}
	const frameworkOverride = (bootParent || input.dependencyManagementPlugin) && properties["spring-framework.version"]
	if (frameworkOverride) frameworkImports.push(resolve(frameworkOverride))
	const plugin = input.bootPlugin && resolve(input.bootPlugin)
	if (bootParent) bootVersions.push(resolve(parent.version ?? ""))
	const managed = bootVersions.length > 0 || (plugin && input.dependencyManagementPlugin)
	if (plugin) bootVersions.push(plugin)
	const selected: { dependency: SpringInput["dependencies"][number]; family: Family }[] = []
	for (const dependency of dependencies) {
		const family = familyOf(dependency)
		if (!family) continue
		selected.push({ dependency, family })
		if (family === "boot" && dependency.version) bootVersions.push(dependency.version)
	}
	// 기존 세대의 프로젝트에는 비교 행을 추가하지 않습니다.
	if (!bootVersions.some((v) => v.startsWith("4.")) && !frameworkImports.some((v) => v.startsWith("7.")) &&
		!selected.some(({ dependency, family }) => family === "framework" && dependency.version?.startsWith("7."))) return

	const boot = bootVersions[0]
	const baseline = Object.hasOwn(baselines, boot) ? baselines[boot] : undefined
	const expected = baseline && { ...baseline, ...common }
	const fixed = (version?: string) => !!version && /^\d+(?:\.\d+){2}(?:[-.][\w.-]+)?$/.test(version)
	const distinctBoot = new Set(bootVersions.filter(fixed))
	const distinctFramework = new Set(frameworkImports.filter(fixed))
	const mixedFrameworkImports = distinctFramework.size > 1
	let mismatch = distinctBoot.size > 1
	let unknown = !baseline || bootVersions.some((v) => !fixed(v))
	const details = [`Boot ${[...new Set(bootVersions)].join(", ") || "unknown"} / Framework ${baseline?.framework ?? "unknown"} (BOM reference only)`]
	const checked: SpringVersionCheck["dependencies"] = []
	const compare = (label: string, version?: string, reference?: string) => {
		const differs = fixed(version) && reference && version !== reference
		if (differs) mismatch = true
		if (!fixed(version)) unknown = true
		details.push(`${label}:${version || "unknown"}${differs ? ` (expected ${reference})` : ""}`)
	}
	for (const version of frameworkImports) compare("spring-framework-bom", version, baseline?.framework)
	for (const { dependency, family } of selected) {
		const { groupId, artifactId, versionOrigin } = dependency
		const reference = expected?.[family]
		let version = dependency.version
		let source = versionOrigin
		if (versionOrigin === "none") {
			if (family === "framework" && frameworkImports.length && !mixedFrameworkImports) {
				version = frameworkImports[0]
				source = "framework-bom"
			} else if (managed && reference && distinctBoot.size === 1 && !(family === "framework" && frameworkImports.length)) {
				const override = family !== "boot" && (bootParent || input.dependencyManagementPlugin) && properties[propertyNames[family]]
				version = override ? resolve(override) : reference
				source = override ? "property" : "boot-bom"
			}
		}
		if (family === "framework" && version && fixed(version)) distinctFramework.add(version)
		compare(`${source} ${artifactId}`, version, reference)
		checked.push({ groupId, artifactId, version, expected: reference })
	}
	if (distinctFramework.size > 1) mismatch = true
	return { status: mismatch ? "mismatch" : unknown ? "unknown" : "match", evidence: details.join("; "), dependencies: checked }
}
