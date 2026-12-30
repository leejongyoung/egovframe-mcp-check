import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkProjectBuild } from "../build/utils/buildFileCheck.js"
import { parseMavenPom } from "../build/utils/mavenPom.js"

const boot = process.argv[2]
assert.ok(["4.1.4", "4.2.1"].includes(boot), "Usage: node scripts/check-spring-pom.mjs 4.1.4|4.2.1")
const template = readFileSync(new URL("../tests/fixtures/spring/pom.xml", import.meta.url), "utf8")
const projectPath = mkdtempSync(join(tmpdir(), "egov-spring-pom-"))
try {
	const pom = join(projectPath, "pom.xml")
	writeFileSync(pom, template.replace("<spring-boot.version>4.1.4", `<spring-boot.version>${boot}`))
	const { modules, generation } = checkProjectBuild({
		projectPath, files: [pom], readFile: (file) => readFileSync(file, "utf8"),
	})
	assert.equal(generation, "unknown", "Boot is not an eGovFrame runtime version")
	const { spring } = modules[0]
	assert.equal(spring?.status, "match", spring?.evidence)
	execFileSync("mvn", ["-B", "-ntp", "org.apache.maven.plugins:maven-help-plugin:3.5.1:effective-pom", "-Doutput=effective.xml"], {
		cwd: projectPath, stdio: "inherit",
	})
	const effective = parseMavenPom(readFileSync(join(projectPath, "effective.xml"), "utf8"))
	assert.equal(effective.properties["maven.compiler.release"], "17")
	assert.equal(effective.properties["spring-boot.version"], boot)
	assert.ok(effective.dependencies.some((dep) => dep.groupId === "org.springframework" && dep.version?.startsWith("7.")))
	const versions = (deps) => Object.fromEntries(deps.map((dep) => [`${dep.groupId}:${dep.artifactId}`, dep.version]))
	assert.deepEqual(versions(spring.dependencies), versions(effective.dependencies))
	console.log(`${spring.evidence}\n${effective.dependencies.length} dependencies match Maven effective POM`)
} finally {
	rmSync(projectPath, { recursive: true, force: true })
}
