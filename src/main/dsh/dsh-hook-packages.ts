import { join, posix as pathPosix } from 'node:path'
import semver from 'semver'
import type { SFTPWrapper } from 'ssh2'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { openDirectory } from '../../shared/open-directory'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import {
  isNoEntryError,
  readdir as readdirRemote
} from '../agent-hooks/installation/remote/hook-sftp-operations'
import { readTextFileRemote } from '../agent-hooks/installation/remote/hook-text-files-remote'

const MAX_DSH_PROFILES = 64
const MAX_DSH_PROFILE_DIR_ENTRIES = 256
const MAX_DSH_MANIFEST_BYTES = 256 * 1024

/** The package Orca's patch row names; DSH imports it from each profile. */
export const DSH_HOOK_EXECUTOR_PACKAGE = '@deepseek-ai/dsh-hooks-claude-code'

/** The DSH engine ships every executor peer except the hook protocol, so profiles must carry both. */
const DSH_HOOK_PACKAGES = [DSH_HOOK_EXECUTOR_PACKAGE, '@deepseek-ai/dsh-hook-protocol'] as const

const DSH_ENGINE_PEER_PACKAGES = [
  '@deepseek-ai/dsh-agent',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-session'
] as const

type PackageManifest = {
  version?: unknown
  engines?: Record<string, unknown>
  peerDependencies?: Record<string, unknown>
  dependencies?: Record<string, unknown>
}

/** Matches DSH's plugin loader semver semantics (`includePrerelease: true`) without importing plugin code. */
export function isDshVersionCompatibleWithRange(runtimeVersion: string, range: string): boolean {
  const trimmed = range.trim()
  if (!trimmed || trimmed === '*' || trimmed === 'workspace:*') {
    return true
  }
  const validRuntime = semver.valid(runtimeVersion.trim())
  if (!validRuntime || !semver.validRange(trimmed, { includePrerelease: true })) {
    return true
  }
  return semver.satisfies(validRuntime, trimmed, { includePrerelease: true })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type BrokenDshProfile = { profileDir: string; problems: string[]; engineVersion: string | null }

function parseManifest(text: string | null): PackageManifest | null {
  if (!text || Buffer.byteLength(text, 'utf8') > MAX_DSH_MANIFEST_BYTES) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isRecord(parsed)) {
      return null
    }
    return {
      version: parsed.version,
      engines: isRecord(parsed.engines) ? parsed.engines : undefined,
      peerDependencies: isRecord(parsed.peerDependencies) ? parsed.peerDependencies : undefined,
      dependencies: isRecord(parsed.dependencies) ? parsed.dependencies : undefined
    }
  } catch {
    return null
  }
}

async function readLocalManifest(filePath: string): Promise<PackageManifest | null> {
  const opened = await openLocalRegularFile(filePath).catch(() => null)
  if (!opened) {
    return null
  }
  try {
    if (opened.stats.size > MAX_DSH_MANIFEST_BYTES) {
      return null
    }
    const buffer = await readLocalFileBounded(
      opened.handle,
      MAX_DSH_MANIFEST_BYTES,
      opened.stats.size
    )
    return parseManifest(buffer.toString('utf8'))
  } catch {
    return null
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

function resolveProfileEngineVersion(
  profileManifest: PackageManifest,
  agentManifest: PackageManifest | null
): string | null {
  if (typeof agentManifest?.version === 'string' && agentManifest.version.trim()) {
    return agentManifest.version.trim()
  }
  const deps = profileManifest.dependencies
  if (deps && typeof deps === 'object') {
    for (const pkg of DSH_ENGINE_PEER_PACKAGES) {
      const spec = deps[pkg]
      if (typeof spec === 'string') {
        const cleaned = spec.replace(/^[~^=]/, '').trim()
        if (semver.valid(cleaned)) {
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

function formatBrokenProfiles(
  broken: readonly {
    profileDir: string
    problems: readonly string[]
    engineVersion: string | null
  }[],
  truncated: { profilesDir: string; checkedProfiles: number } | null
): string | null {
  const truncationNote = truncated
    ? `Checked only the first ${truncated.checkedProfiles} DSH profile(s) in ${truncated.profilesDir}; additional entries were not verified.`
    : null
  if (broken.length === 0) {
    return truncationNote
  }
  const list = broken
    .map(({ profileDir, problems }) => `${profileDir} (${problems.join('; ')})`)
    .join('; ')
  const versionPin = broken.find((entry) => entry.engineVersion)?.engineVersion ?? '<dsh version>'
  const install = DSH_HOOK_PACKAGES.map((pkg) => `${pkg}@${versionPin}`).join(' ')
  const base = `These DSH profiles cannot load Quibo's hooks, so their sessions send no events to Quibo: ${list}. Run \`pnpm add ${install}\` in each profile directory (npm latest is an older, incompatible line).`
  return truncationNote ? `${base} ${truncationNote}` : base
}

/** Null when every DSH profile can load the row, or when DSH has not created a profile yet. */
export async function describeDshProfilesMissingHookPackages(
  dshHome: string
): Promise<string | null> {
  const profilesDir = join(dshHome, 'profiles')
  let dir
  try {
    dir = await openDirectory(profilesDir)
  } catch (error) {
    return isDefinitiveAbsence(error)
      ? null
      : `Could not read the DSH profiles directory ${profilesDir}`
  }
  const broken: BrokenDshProfile[] = []
  let scannedEntries = 0
  let checkedProfiles = 0
  let truncated = false
  try {
    while (scannedEntries < MAX_DSH_PROFILE_DIR_ENTRIES && checkedProfiles < MAX_DSH_PROFILES) {
      const entry = await dir.read()
      if (!entry) {
        break
      }
      scannedEntries += 1
      if (!entry.isDirectory() && !entry.isSymbolicLink()) {
        continue
      }
      const profileDir = join(profilesDir, entry.name)
      const profileManifest = await readLocalManifest(join(profileDir, 'package.json'))
      if (!profileManifest) {
        continue
      }
      checkedProfiles += 1
      const [engineManifest, ...hookManifests] = await Promise.all([
        readLocalManifest(
          join(profileDir, 'node_modules', '@deepseek-ai', 'dsh-agent', 'package.json')
        ),
        // DSH resolves the row only from the profile's own node_modules; a parent copy cannot reach engine peers.
        ...DSH_HOOK_PACKAGES.map((pkg) =>
          readLocalManifest(join(profileDir, 'node_modules', pkg, 'package.json'))
        )
      ])
      const engineVersion = resolveProfileEngineVersion(profileManifest, engineManifest)
      const problems: string[] = []
      DSH_HOOK_PACKAGES.forEach((pkg, index) => {
        const manifest = hookManifests[index]
        if (!manifest) {
          problems.push(`missing ${pkg}`)
          return
        }
        const incompatible = describeIncompatibleDshHookPackage(pkg, manifest, engineVersion)
        if (incompatible) {
          problems.push(`incompatible ${incompatible}`)
        }
      })
      if (problems.length > 0) {
        broken.push({ profileDir, problems, engineVersion })
      }
    }
    if (
      (scannedEntries >= MAX_DSH_PROFILE_DIR_ENTRIES || checkedProfiles >= MAX_DSH_PROFILES) &&
      (await dir.read()) !== null
    ) {
      truncated = true
    }
  } finally {
    await dir.close().catch(() => undefined)
  }
  return formatBrokenProfiles(broken, truncated ? { profilesDir, checkedProfiles } : null)
}

/** Async SFTP counterpart so remote hook installs verify profile packages instead of blindly reporting installed. */
export async function describeRemoteDshProfilesMissingHookPackages(
  sftp: SFTPWrapper,
  remoteDshHome: string
): Promise<string | null> {
  const profilesDir = pathPosix.join(remoteDshHome, 'profiles')
  let entries
  try {
    entries = await readdirRemote(sftp, profilesDir)
  } catch (error) {
    return isNoEntryError(error) ? null : `Could not read the DSH profiles directory ${profilesDir}`
  }
  const broken: BrokenDshProfile[] = []
  let scannedEntries = 0
  let checkedProfiles = 0
  let truncated = false
  for (const entry of entries) {
    if (
      entry.filename === '.' ||
      entry.filename === '..' ||
      entry.attrs?.isDirectory?.() === false
    ) {
      continue
    }
    if (scannedEntries >= MAX_DSH_PROFILE_DIR_ENTRIES || checkedProfiles >= MAX_DSH_PROFILES) {
      truncated = true
      break
    }
    scannedEntries += 1
    const profileDir = pathPosix.join(profilesDir, entry.filename)
    const profileRaw = await readTextFileRemote(
      sftp,
      pathPosix.join(profileDir, 'package.json')
    ).catch(() => null)
    const profileManifest = parseManifest(profileRaw)
    if (!profileManifest) {
      continue
    }
    checkedProfiles += 1
    const [engineRaw, ...hookRaws] = await Promise.all([
      readTextFileRemote(
        sftp,
        pathPosix.join(profileDir, 'node_modules', '@deepseek-ai', 'dsh-agent', 'package.json')
      ).catch(() => null),
      ...DSH_HOOK_PACKAGES.map((pkg) =>
        readTextFileRemote(
          sftp,
          pathPosix.join(profileDir, 'node_modules', pkg, 'package.json')
        ).catch(() => null)
      )
    ])
    const engineVersion = resolveProfileEngineVersion(profileManifest, parseManifest(engineRaw))
    const problems: string[] = []
    DSH_HOOK_PACKAGES.forEach((pkg, index) => {
      const manifest = parseManifest(hookRaws[index] ?? null)
      if (!manifest) {
        problems.push(`missing ${pkg}`)
        return
      }
      const incompatible = describeIncompatibleDshHookPackage(pkg, manifest, engineVersion)
      if (incompatible) {
        problems.push(`incompatible ${incompatible}`)
      }
    })
    if (problems.length > 0) {
      broken.push({ profileDir, problems, engineVersion })
    }
  }
  return formatBrokenProfiles(broken, truncated ? { profilesDir, checkedProfiles } : null)
}
