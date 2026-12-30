import { join, posix as pathPosix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { openDirectory } from '#shared/open-directory'
import { satisfiesSemver, validSemverRange } from '#shared/semver/semver-range'
import { validSemver } from '#shared/semver/semver-version'
import {
  isNoEntryError,
  readdir as readdirRemote
} from '../agent-hooks/installation/remote/hook-sftp-operations'
import { readTextFileRemote } from '../agent-hooks/installation/remote/hook-text-files-remote'
import type { CommandOverrideSettings } from '../agent-hooks/installation/local-agent-cli-presence'
import { dshInstallationsLackPackages } from './dsh-installation-packages'
import {
  parseManifest,
  readLocalManifest,
  type ManifestRead,
  type PackageManifest
} from './dsh-package-manifest'

const MAX_DSH_PROFILES = 64
const MAX_DSH_PROFILE_DIR_ENTRIES = 256

/** The package Orca's patch row names; DSH imports it from each profile. */
export const DSH_HOOK_EXECUTOR_PACKAGE = '@deepseek-ai/dsh-hooks-claude-code'

/** The DSH engine ships every executor peer except the hook protocol, so profiles must carry both. */
const DSH_HOOK_PACKAGES = [DSH_HOOK_EXECUTOR_PACKAGE, '@deepseek-ai/dsh-hook-protocol'] as const

const DSH_ENGINE_PEER_PACKAGES = [
  '@deepseek-ai/dsh-agent',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-session'
] as const

/** Matches DSH's plugin loader semver semantics (`includePrerelease: true`) without importing plugin code. */
export function isDshVersionCompatibleWithRange(runtimeVersion: string, range: string): boolean {
  const trimmed = range.trim()
  if (!trimmed || trimmed === '*' || trimmed === 'workspace:*') {
    return true
  }
  const validRuntime = validSemver(runtimeVersion.trim())
  if (!validRuntime || !validSemverRange(trimmed, { includePrerelease: true })) {
    return true
  }
  return satisfiesSemver(validRuntime, trimmed, { includePrerelease: true })
}

type DshProfileCheck = {
  profileDir: string
  problems: string[]
  engineVersion: string | null
  /** A hook package is proven absent, not merely unreadable or outside a version range. */
  lacksPackage: boolean
}

export type DshHookPackagesCheck = {
  /** Null when every DSH profile can load the row, or when DSH has not created a profile yet. */
  detail: string | null
  /** True only when a complete check proves that neither a profile nor DSH itself carries the packages. */
  noProfileCanLoad: boolean
}

async function readRemoteManifest(sftp: SFTPWrapper, filePath: string): Promise<ManifestRead> {
  try {
    const text = await readTextFileRemote(sftp, filePath)
    return text === null ? 'absent' : parseManifest(text)
  } catch {
    return 'unreadable'
  }
}

function resolveProfileEngineVersion(
  profileManifest: PackageManifest,
  agentManifest: ManifestRead
): string | null {
  if (
    typeof agentManifest === 'object' &&
    typeof agentManifest.version === 'string' &&
    agentManifest.version.trim()
  ) {
    return agentManifest.version.trim()
  }
  const deps = profileManifest.dependencies
  if (deps && typeof deps === 'object') {
    for (const pkg of DSH_ENGINE_PEER_PACKAGES) {
      const spec = deps[pkg]
      if (typeof spec === 'string') {
        const cleaned = spec.replace(/^[~^=]/, '').trim()
        if (validSemver(cleaned)) {
          return cleaned
        }
      }
    }
  }
  return null
}

/** Returns why a hook package manifest cannot load in a profile running `engineVersion`, or null if compatible. */
export function describeIncompatibleDshHookPackage(
  pkg: string,
  manifest: PackageManifest,
  engineVersion: string | null
): string | null {
  if (!engineVersion) {
    return null
  }
  const pkgVersion = typeof manifest.version === 'string' ? manifest.version.trim() : ''
  // Exact-version match between plugin and runtime is always exempt in DSH's loader.
  if (pkgVersion && pkgVersion === engineVersion) {
    return null
  }
  const enginesDsh = manifest.engines?.dsh
  if (
    typeof enginesDsh === 'string' &&
    !isDshVersionCompatibleWithRange(engineVersion, enginesDsh)
  ) {
    return `${pkg}@${pkgVersion || '?'} (requires dsh ${enginesDsh}, profile runs ${engineVersion})`
  }
  const peers = manifest.peerDependencies
  if (peers && typeof peers === 'object') {
    for (const peer of DSH_ENGINE_PEER_PACKAGES) {
      const range = peers[peer]
      if (typeof range === 'string' && !isDshVersionCompatibleWithRange(engineVersion, range)) {
        return `${pkg}@${pkgVersion || '?'} (requires ${peer} ${range}, profile runs ${engineVersion})`
      }
    }
  }
  return null
}

/** Null when the directory holds no profile manifest. */
async function checkProfile(
  profilesDir: string,
  profileName: string,
  joinPath: (...parts: string[]) => string,
  readManifest: (filePath: string) => Promise<ManifestRead>
): Promise<DshProfileCheck | 'unreadable' | null> {
  const profileDir = joinPath(profilesDir, profileName)
  const profileManifest = await readManifest(joinPath(profileDir, 'package.json'))
  if (typeof profileManifest === 'string') {
    return profileManifest === 'absent' ? null : profileManifest
  }
  const [engineManifest, ...hookManifests] = await Promise.all([
    readManifest(joinPath(profileDir, 'node_modules', '@deepseek-ai', 'dsh-agent', 'package.json')),
    ...DSH_HOOK_PACKAGES.map(async (pkg) => {
      const own = await readManifest(joinPath(profileDir, 'node_modules', pkg, 'package.json'))
      // DSH falls back to the directory all profiles share; a copy above that cannot reach engine peers.
      return own === 'absent'
        ? await readManifest(joinPath(profilesDir, 'node_modules', pkg, 'package.json'))
        : own
    })
  ])
  const engineVersion = resolveProfileEngineVersion(profileManifest, engineManifest)
  const problems: string[] = []
  DSH_HOOK_PACKAGES.forEach((pkg, index) => {
    const manifest = hookManifests[index]
    if (typeof manifest === 'string') {
      problems.push(`${manifest === 'absent' ? 'missing' : 'unreadable'} ${pkg}`)
      return
    }
    const incompatible = describeIncompatibleDshHookPackage(pkg, manifest, engineVersion)
    if (incompatible) {
      problems.push(`incompatible ${incompatible}`)
    }
  })
  return { profileDir, problems, engineVersion, lacksPackage: hookManifests.includes('absent') }
}

function summarizeProfiles(
  profilesDir: string,
  checks: readonly (DshProfileCheck | 'unreadable')[],
  truncated: boolean
): string | null {
  const profiles = checks.filter((check) => check !== 'unreadable')
  const truncationNote = truncated
    ? `Checked only the first ${profiles.length} DSH profile(s) in ${profilesDir}; additional entries were not verified.`
    : null
  const broken = profiles.filter((profile) => profile.problems.length > 0)
  if (broken.length === 0) {
    return truncationNote
  }
  const list = broken
    .map(({ profileDir, problems }) => `${profileDir} (${problems.join('; ')})`)
    .join('; ')
  const byVersion = Map.groupBy(broken, ({ engineVersion }) => engineVersion ?? '<dsh version>')
  const installs = Array.from(byVersion, ([version, group]) => {
    const packages = DSH_HOOK_PACKAGES.map((pkg) => `${pkg}@${version}`).join(' ')
    const directories =
      byVersion.size === 1
        ? 'each profile directory'
        : group.map(({ profileDir }) => profileDir).join(', ')
    return `\`pnpm add ${packages}\` in ${directories}`
  }).join('; ')
  const base = `These DSH profiles cannot load Orca's hooks, so their sessions send no events to Orca: ${list}. Run ${installs} (npm latest is an older, incompatible line).`
  return truncationNote ? `${base} ${truncationNote}` : base
}

async function checkProfiles(
  profilesDir: string,
  /** One item per directory entry; null for an entry that cannot be a profile. */
  names: AsyncIterable<string | null>,
  joinPath: (...parts: string[]) => string,
  readManifest: (filePath: string) => Promise<ManifestRead>,
  isAbsent: (error: unknown) => boolean,
  /** Unproven by default: SFTP cannot tell which DSH a remote host runs. */
  installationsLackPackages = async (): Promise<boolean> => false
): Promise<DshHookPackagesCheck> {
  const checks: (DshProfileCheck | 'unreadable')[] = []
  let scannedEntries = 0
  let truncated = false
  try {
    for await (const name of names) {
      if (scannedEntries >= MAX_DSH_PROFILE_DIR_ENTRIES || checks.length >= MAX_DSH_PROFILES) {
        truncated = true
        break
      }
      scannedEntries += 1
      const check =
        name === null ? null : await checkProfile(profilesDir, name, joinPath, readManifest)
      if (check) {
        checks.push(check)
      }
    }
  } catch (error) {
    return {
      detail: isAbsent(error) ? null : `Could not read the DSH profiles directory ${profilesDir}`,
      noProfileCanLoad: false
    }
  }
  const noProfileCanLoad =
    !truncated &&
    checks.length > 0 &&
    checks.every((check) => check !== 'unreadable' && check.lacksPackage) &&
    (await installationsLackPackages())
  return { detail: summarizeProfiles(profilesDir, checks, truncated), noProfileCanLoad }
}

async function* localProfileNames(profilesDir: string): AsyncGenerator<string | null> {
  for await (const entry of await openDirectory(profilesDir)) {
    yield entry.isDirectory() || entry.isSymbolicLink() ? entry.name : null
  }
}

async function* remoteProfileNames(
  sftp: SFTPWrapper,
  profilesDir: string
): AsyncGenerator<string | null> {
  for (const { filename, attrs } of await readdirRemote(sftp, profilesDir)) {
    // SFTP listings describe a linked profile as the link itself.
    const isOther = attrs?.isDirectory?.() === false && !attrs.isSymbolicLink?.()
    yield isOther || filename === '.' || filename === '..' ? null : filename
  }
}

export function checkDshHookPackages(
  dshHome: string,
  settings?: CommandOverrideSettings
): Promise<DshHookPackagesCheck> {
  const profilesDir = join(dshHome, 'profiles')
  const names = localProfileNames(profilesDir)
  return checkProfiles(profilesDir, names, join, readLocalManifest, isDefinitiveAbsence, () =>
    dshInstallationsLackPackages(DSH_HOOK_PACKAGES, settings)
  )
}

/** Async SFTP counterpart so remote hook installs verify profile packages instead of blindly reporting installed. */
export function checkRemoteDshHookPackages(
  sftp: SFTPWrapper,
  remoteDshHome: string
): Promise<DshHookPackagesCheck> {
  const profilesDir = pathPosix.join(remoteDshHome, 'profiles')
  const readManifest = (filePath: string): Promise<ManifestRead> =>
    readRemoteManifest(sftp, filePath)
  const names = remoteProfileNames(sftp, profilesDir)
  return checkProfiles(profilesDir, names, pathPosix.join, readManifest, isNoEntryError)
}
