import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, win32 } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  resolveJavaLombokAgent,
  resolveLombokCacheDirs,
  withLombokAgentArg
} from './java-lombok-agent'
import { OFFICIAL_LOMBOK_JAR_SHA256, verifyLombokJarHash } from './java-lombok-allowlist'
import { detectLombokUsage } from './java-lombok-detection'

function sha256Of(content: string): string {
  return createHash('sha256').update(content, 'utf-8').digest('hex')
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf-8')
}

function seedMavenLombokJar(
  homeDir: string,
  version: string,
  content = `official-lombok-${version}`
): { jarPath: string; sha256: string } {
  const jarPath = join(
    homeDir,
    '.m2',
    'repository',
    'org',
    'projectlombok',
    'lombok',
    version,
    `lombok-${version}.jar`
  )
  writeFile(jarPath, content)
  return { jarPath, sha256: sha256Of(content) }
}

function seedGradleLombokJar(
  gradleHome: string,
  version: string,
  hash: string,
  content = `official-lombok-${version}`
): { jarPath: string; sha256: string } {
  const jarPath = join(
    gradleHome,
    'caches',
    'modules-2',
    'files-2.1',
    'org.projectlombok',
    'lombok',
    version,
    hash,
    `lombok-${version}.jar`
  )
  writeFile(jarPath, content)
  return { jarPath, sha256: sha256Of(content) }
}

describe('java-lombok-agent', () => {
  let rootDir: string
  let worktreeDir: string
  let homeDir: string
  let stagingDir: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-java-lombok-'))
    stagingDir = join(rootDir, 'staged')
    worktreeDir = join(rootDir, 'repo')
    homeDir = join(rootDir, 'home')
    mkdirSync(worktreeDir, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  it('enforces the SHA-256 allowlist across Maven and Gradle caches and skips hashing unlisted versions', async () => {
    const gradleHome = join(rootDir, 'custom-gradle')
    writeFile(
      join(worktreeDir, 'pom.xml'),
      `<project><dependencies><dependency><groupId>org.projectlombok</groupId><artifactId>lombok</artifactId></dependency></dependencies></project>`
    )
    const fakeNewest = seedMavenLombokJar(homeDir, '999.0.0', 'evil-payload')
    const tampered48 = seedMavenLombokJar(homeDir, '1.18.48', 'tampered-1.18.48')
    const gradleApproved42 = seedGradleLombokJar(gradleHome, '1.18.42', 'bbb222')
    const allowlist = {
      '1.18.42': gradleApproved42.sha256,
      '1.18.48': sha256Of('real-official-1.18.48')
    }

    const result = await resolveJavaLombokAgent(worktreeDir, {
      stagingDir,
      homeDir,
      env: { GRADLE_USER_HOME: gradleHome },
      allowedSha256ByVersion: allowlist
    })

    const stagedJar = join(stagingDir, `lombok-${gradleApproved42.sha256}.jar`)
    expect(result).toEqual({
      detected: true,
      jarPath: stagedJar,
      version: '1.18.42',
      rejectedJars: [
        {
          jarPath: fakeNewest.jarPath,
          version: '999.0.0',
          reason: 'unknown-version'
        },
        {
          jarPath: tampered48.jarPath,
          version: '1.18.48',
          reason: 'sha256-mismatch',
          sha256: tampered48.sha256
        }
      ]
    })
    expect(withLombokAgentArg(['--jvm-arg=-Dx=1'], result.jarPath)).toEqual([
      '--jvm-arg=-Dx=1',
      `--jvm-arg=-javaagent:${stagedJar}`
    ])
  })

  it('recomputes memoized SHA-256 when a cached jar changes on disk', async () => {
    writeFile(
      join(worktreeDir, 'pom.xml'),
      `<project><dependencies><dependency><groupId>org.projectlombok</groupId><artifactId>lombok</artifactId></dependency></dependencies></project>`
    )
    const initial = seedMavenLombokJar(homeDir, '1.18.48', 'official-bytes')
    const allowlist = { '1.18.48': initial.sha256 }

    const first = await resolveJavaLombokAgent(worktreeDir, {
      stagingDir,
      homeDir,
      env: {},
      allowedSha256ByVersion: allowlist
    })
    expect(first.jarPath).toBe(join(stagingDir, `lombok-${initial.sha256}.jar`))

    const tampered = 'tampered-bytes-longer'
    writeFile(initial.jarPath, tampered)
    const second = await resolveJavaLombokAgent(worktreeDir, {
      stagingDir,
      homeDir,
      env: {},
      allowedSha256ByVersion: allowlist
    })
    expect(second).toEqual({
      detected: true,
      jarPath: null,
      version: null,
      rejectedJars: [
        {
          jarPath: initial.jarPath,
          version: '1.18.48',
          reason: 'sha256-mismatch',
          sha256: sha256Of(tampered)
        }
      ]
    })
  })

  it('never resolves jars from paths written in repository build files and validates the embedded allowlist', async () => {
    writeFile(join(worktreeDir, 'evil.jar'), 'evil')
    writeFile(
      join(worktreeDir, 'pom.xml'),
      `<project>
        <properties><lombok.version>../../../../repo/evil</lombok.version></properties>
        <dependencies>
          <dependency>
            <groupId>org.projectlombok</groupId>
            <artifactId>lombok</artifactId>
            <version>\${lombok.version}</version>
          </dependency>
        </dependencies>
      </project>`
    )

    await expect(
      resolveJavaLombokAgent(worktreeDir, { homeDir, env: {}, stagingDir })
    ).resolves.toEqual({
      detected: true,
      jarPath: null,
      version: null,
      rejectedJars: []
    })

    expect(
      verifyLombokJarHash(
        '1.18.48',
        '85477a4655ebb2c074a9099cfb749be454449fee564d4282610df1b85f7c508b'
      )
    ).toBe('verified')
    expect(verifyLombokJarHash('1.18.48', '0'.repeat(64))).toBe('sha256-mismatch')
    expect(verifyLombokJarHash('999.0.0', '0'.repeat(64))).toBe('unknown-version')
    expect(verifyLombokJarHash('toString', '0'.repeat(64))).toBe('unknown-version')
    for (const digest of Object.values(OFFICIAL_LOMBOK_JAR_SHA256)) {
      expect(digest).toMatch(/^[0-9a-f]{64}$/)
    }
  })

  it('detects Lombok across Maven/Gradle/TOML/freefair while ignoring comments, glob strings, and skipped tool dirs', async () => {
    // Globs containing '/*' inside strings must not swallow subsequent Lombok declarations.
    expect(
      detectLombokUsage([
        {
          name: 'build.gradle',
          content: `sourceSets { main { java { include '**/*.java' } } }\ndependencies { compileOnly 'org.projectlombok:lombok:1.18.42' }\n`
        }
      ])
    ).toBe(true)
    for (const content of [
      `dependencies { compileOnly group: 'org.projectlombok', name: 'lombok', version: '1.18.42' }`,
      `dependencies { compileOnly name: 'lombok', group: 'org.projectlombok', version: '1.18.42' }`,
      `dependencies { compileOnly(name = "lombok", group = "org.projectlombok", version = "1.18.42") }`
    ]) {
      expect(detectLombokUsage([{ name: 'build.gradle', content }])).toBe(true)
    }
    expect(
      detectLombokUsage([
        {
          name: 'build.gradle.kts',
          content: `plugins { id("io.freefair.lombok") version "8.10" }`
        }
      ])
    ).toBe(true)
    expect(
      detectLombokUsage([
        {
          name: 'libs.versions.toml',
          content: `[plugins]\nlombok = { id = "io.freefair.lombok", version = "8.10" }`
        }
      ])
    ).toBe(true)
    expect(
      detectLombokUsage([
        {
          name: 'build.gradle.kts',
          content: `// id("io.freefair.lombok") version "8.10"\n/* compileOnly("org.projectlombok:lombok:1.18.42") */`
        }
      ])
    ).toBe(false)

    // Tool and build output directories (.orca, target) must be skipped when scanning a worktree.
    writeFile(
      join(worktreeDir, 'pom.xml'),
      `<project><!-- <groupId>org.projectlombok</groupId><artifactId>lombok</artifactId> --></project>`
    )
    writeFile(
      join(worktreeDir, 'target', 'pom.xml'),
      `<project><groupId>org.projectlombok</groupId><artifactId>lombok</artifactId></project>`
    )
    writeFile(
      join(worktreeDir, '.orca', 'worktrees', 'other', 'pom.xml'),
      `<project><groupId>org.projectlombok</groupId><artifactId>lombok</artifactId></project>`
    )
    const cached = seedMavenLombokJar(homeDir, '1.18.42')

    const nonLombok = await resolveJavaLombokAgent(worktreeDir, {
      stagingDir,
      homeDir,
      env: {},
      allowedSha256ByVersion: { '1.18.42': cached.sha256 }
    })
    expect(nonLombok).toEqual({ detected: false, jarPath: null, version: null, rejectedJars: [] })

    expect(
      resolveLombokCacheDirs({
        homeDir: 'C:\\Users\\fabio',
        env: {},
        mavenSettingsXml:
          '<settings><localRepository>${user.home}\\custom-m2</localRepository></settings>',
        pathApi: win32
      })
    ).toEqual({
      mavenLombokDir: 'C:\\Users\\fabio\\custom-m2\\org\\projectlombok\\lombok',
      gradleLombokDir:
        'C:\\Users\\fabio\\.gradle\\caches\\modules-2\\files-2.1\\org.projectlombok\\lombok'
    })
  })
})
