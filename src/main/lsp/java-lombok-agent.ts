import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { stageVerifiedLombokJar } from './java-lombok-staging'
import {
  OFFICIAL_LOMBOK_JAR_SHA256,
  selectVerifiedLombokJar,
  type DiscoveredLombokJar,
  type RejectedLombokJar
} from './java-lombok-allowlist'
import {
  detectLombokUsage,
  isValidLombokVersion,
  sortLombokCandidatesNewestFirst,
  withLombokAgentArg,
  type BuildFileSnapshot
} from './java-lombok-detection'

export { withLombokAgentArg, type RejectedLombokJar }

export type JavaLombokResolution = {
  detected: boolean
  jarPath: string | null
  version: string | null
  rejectedJars: RejectedLombokJar[]
}

export type PathLike = Pick<typeof path, 'join' | 'sep'>

export type LombokCacheOptions = {
  homeDir?: string
  env?: NodeJS.ProcessEnv
  pathApi?: PathLike
  allowedSha256ByVersion?: Readonly<Record<string, string>>
  /** Orca-owned directory the verified jar is copied into before the JVM loads it. */
  stagingDir?: string
}

const MAX_WALK_DEPTH = 4
const MAX_SCANNED_DIRS = 500
const MAX_BUILD_FILE_BYTES = 512 * 1024

const SKIP_DIRS = new Set([
  '.git',
  '.orca',
  '.gradle',
  '.idea',
  '.vscode',
  '.eclipse',
  '.settings',
  '.mvn',
  '.cache',
  'node_modules',
  'target',
  'build',
  'out',
  'dist',
  'bin'
])

const BUILD_FILE_NAMES = new Set([
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
  'libs.versions.toml'
])

const MAVEN_LOCAL_REPO_OPT_RE = /(?:^|\s)-Dmaven\.repo\.local=(?:"([^"]+)"|'([^']+)'|(\S+))/
const MAVEN_SETTINGS_LOCAL_REPO_RE = /<localRepository>\s*([^<]+?)\s*<\/localRepository>/

export function parseMavenLocalRepository(
  mavenOpts: string | undefined,
  settingsXml: string | undefined,
  homeDir: string,
  pathApi: PathLike = path
): string {
  const fromOpts = mavenOpts ? MAVEN_LOCAL_REPO_OPT_RE.exec(mavenOpts) : null
  const optsPath = (fromOpts?.[1] ?? fromOpts?.[2] ?? fromOpts?.[3])?.trim()
  if (optsPath) {
    return expandUserHome(optsPath, homeDir, pathApi)
  }
  if (settingsXml) {
    const clean = settingsXml.replace(/<!--[\s\S]*?-->/g, '')
    const match = MAVEN_SETTINGS_LOCAL_REPO_RE.exec(clean)
    const configured = match?.[1]?.trim()
    if (configured) {
      return expandUserHome(configured, homeDir, pathApi)
    }
  }
  return pathApi.join(homeDir, '.m2', 'repository')
}

function expandUserHome(rawPath: string, homeDir: string, pathApi: PathLike): string {
  if (rawPath === '${user.home}') {
    return homeDir
  }
  if (rawPath.startsWith('${user.home}/') || rawPath.startsWith('${user.home}\\')) {
    const rest = rawPath.slice('${user.home}'.length + 1)
    return pathApi.join(homeDir, rest)
  }
  return rawPath
}

export function resolveLombokCacheDirs(options: {
  homeDir: string
  env: NodeJS.ProcessEnv
  mavenSettingsXml?: string
  pathApi?: PathLike
}): { mavenLombokDir: string; gradleLombokDir: string } {
  const pathApi = options.pathApi ?? path
  const mavenRepoRoot = parseMavenLocalRepository(
    options.env.MAVEN_OPTS,
    options.mavenSettingsXml,
    options.homeDir,
    pathApi
  )
  const gradleHome =
    options.env.GRADLE_USER_HOME?.trim() || pathApi.join(options.homeDir, '.gradle')
  return {
    mavenLombokDir: pathApi.join(mavenRepoRoot, 'org', 'projectlombok', 'lombok'),
    gradleLombokDir: pathApi.join(
      gradleHome,
      'caches',
      'modules-2',
      'files-2.1',
      'org.projectlombok',
      'lombok'
    )
  }
}

async function readTextIfSmall(filePath: string): Promise<string | null> {
  try {
    const info = await stat(filePath)
    if (!info.isFile() || info.size > MAX_BUILD_FILE_BYTES) {
      return null
    }
    return await readFile(filePath, 'utf-8')
  } catch {
    return null
  }
}

async function statRegularFile(
  filePath: string
): Promise<{ size: number; mtimeMs: number } | null> {
  try {
    const info = await stat(filePath)
    return info.isFile() ? { size: info.size, mtimeMs: info.mtimeMs } : null
  } catch {
    return null
  }
}

async function scanBuildFiles(
  worktreePath: string,
  pathApi: PathLike
): Promise<BuildFileSnapshot[]> {
  const results: BuildFileSnapshot[] = []
  const queue: { dir: string; depth: number }[] = [{ dir: worktreePath, depth: 0 }]
  let scannedDirs = 0

  while (queue.length > 0 && scannedDirs < MAX_SCANNED_DIRS) {
    const current = queue.shift()
    if (!current) {
      break
    }
    scannedDirs++
    let entries
    try {
      entries = await readdir(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (current.depth < MAX_WALK_DEPTH && !SKIP_DIRS.has(entry.name)) {
          queue.push({ dir: pathApi.join(current.dir, entry.name), depth: current.depth + 1 })
        }
        continue
      }
      if (!entry.isFile() || !BUILD_FILE_NAMES.has(entry.name)) {
        continue
      }
      const content = await readTextIfSmall(pathApi.join(current.dir, entry.name))
      if (content !== null) {
        results.push({ name: entry.name, content })
      }
    }
  }
  return results
}

async function listMavenLombokJars(
  mavenLombokDir: string,
  pathApi: PathLike
): Promise<DiscoveredLombokJar[]> {
  let versionDirs
  try {
    versionDirs = await readdir(mavenLombokDir, { withFileTypes: true })
  } catch {
    return []
  }
  const candidates: DiscoveredLombokJar[] = []
  for (const entry of versionDirs) {
    if (!entry.isDirectory() || !isValidLombokVersion(entry.name)) {
      continue
    }
    const jarPath = pathApi.join(mavenLombokDir, entry.name, `lombok-${entry.name}.jar`)
    const info = await statRegularFile(jarPath)
    if (info) {
      candidates.push({ version: entry.name, jarPath, ...info })
    }
  }
  return candidates
}

async function listGradleLombokJars(
  gradleLombokDir: string,
  pathApi: PathLike
): Promise<DiscoveredLombokJar[]> {
  let versionDirs
  try {
    versionDirs = await readdir(gradleLombokDir, { withFileTypes: true })
  } catch {
    return []
  }
  const candidates: DiscoveredLombokJar[] = []
  for (const versionEntry of versionDirs) {
    if (!versionEntry.isDirectory() || !isValidLombokVersion(versionEntry.name)) {
      continue
    }
    const versionDir = pathApi.join(gradleLombokDir, versionEntry.name)
    let hashDirs
    try {
      hashDirs = await readdir(versionDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const hashEntry of hashDirs) {
      if (!hashEntry.isDirectory()) {
        continue
      }
      const jarPath = pathApi.join(versionDir, hashEntry.name, `lombok-${versionEntry.name}.jar`)
      const info = await statRegularFile(jarPath)
      if (info) {
        candidates.push({ version: versionEntry.name, jarPath, ...info })
      }
    }
  }
  return candidates
}

export async function resolveJavaLombokAgent(
  worktreePath: string,
  options: LombokCacheOptions = {}
): Promise<JavaLombokResolution> {
  const pathApi = options.pathApi ?? path
  const buildFiles = await scanBuildFiles(worktreePath, pathApi)
  if (!detectLombokUsage(buildFiles)) {
    return { detected: false, jarPath: null, version: null, rejectedJars: [] }
  }

  const homeDir = options.homeDir ?? homedir()
  const env = options.env ?? process.env
  const allowlist = options.allowedSha256ByVersion ?? OFFICIAL_LOMBOK_JAR_SHA256
  const settingsXml = await readTextIfSmall(pathApi.join(homeDir, '.m2', 'settings.xml'))
  const { mavenLombokDir, gradleLombokDir } = resolveLombokCacheDirs({
    homeDir,
    env,
    mavenSettingsXml: settingsXml ?? undefined,
    pathApi
  })

  const [mavenJars, gradleJars] = await Promise.all([
    listMavenLombokJars(mavenLombokDir, pathApi),
    listGradleLombokJars(gradleLombokDir, pathApi)
  ])
  // Always pick the newest allowlisted official jar across Maven and Gradle: the agent instruments
  // jdtls's JVM (e.g. Java 25), and SHA-256 verification prevents loading tampered/untrusted jars.
  const ordered = sortLombokCandidatesNewestFirst([...mavenJars, ...gradleJars])
  const { selected, rejectedJars } = await selectVerifiedLombokJar(ordered, allowlist)
  const stagedPath = selected
    ? await stageVerifiedLombokJar(
        selected.jarPath,
        allowlist[selected.version],
        options.stagingDir ?? path.join(getCanonicalUserDataPath(), 'language-servers', 'lombok')
      ).catch(() => null)
    : null
  return {
    detected: true,
    jarPath: stagedPath,
    version: stagedPath ? (selected?.version ?? null) : null,
    rejectedJars
  }
}
