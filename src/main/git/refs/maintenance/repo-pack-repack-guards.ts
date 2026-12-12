import { readFile, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import {
  isWslUncPath,
  parseWslUncPath,
  toWindowsWslDrivePath,
  toWindowsWslPath
} from '../../../../shared/file-access/wsl-paths'
import { isMissingPackIndexPath } from './repo-pack-index-state'

// Git 2.56.0 fixed concurrent MIDX readers returning missing objects when geometric repack deletes packs.
export const GEOMETRIC_MAINTENANCE_MIN_VERSION = [2, 56] as const
// Match Git's 12-hour gc.pid freshness limit (`builtin/gc.c:463`).
const GC_PID_FRESHNESS_MS = 12 * 60 * 60_000

export function supportsGeometricMaintenance(versionOutput: string): boolean {
  // Require a complete stable major.minor.patch token (allows vendor suffixes like `.windows.1` or `(Apple Git-...)`, rejects `-rc`, `.GIT`, truncated `2.56`).
  const match = /^git version (\d+)\.(\d+)\.(\d+)(?:$|[ \t]|\.(?:windows|vfs)\.\d+)/.exec(
    versionOutput.trim()
  )
  if (!match) {
    return false
  }
  const major = Number(match[1])
  const minor = Number(match[2])
  const [minMajor, minMinor] = GEOMETRIC_MAINTENANCE_MIN_VERSION
  return major > minMajor || (major === minMajor && minor >= minMinor)
}

/** Parse Git integer config values including hex/octal prefixes and k/m/g suffixes (`parse.c:18-47`). */
export function parseGitConfigInt(value: string | null): number | null {
  if (value === null || value === '') {
    return null
  }
  const match = /^([+-]?)(0x[0-9a-f]+|0[0-7]*|[1-9]\d*)([kmg])?$/i.exec(value)
  if (!match) {
    return null
  }
  const sign = match[1] === '-' ? -1 : 1
  const digits = match[2]
  const radix = /^0x/i.test(digits) ? 16 : digits.startsWith('0') && digits.length > 1 ? 8 : 10
  const parsed = Number.parseInt(digits, radix)
  if (!Number.isFinite(parsed)) {
    return null
  }
  const unit = match[3]?.toLowerCase()
  const multiplier = unit === 'k' ? 1024 : unit === 'm' ? 1024 ** 2 : unit === 'g' ? 1024 ** 3 : 1
  return sign * parsed * multiplier
}

export function parseGitConfigBool(value: string | null, fallbackOnInvalid: boolean): boolean {
  if (value === null) {
    return true
  }
  if (value === '') {
    return false
  }
  if (/^(?:true|yes|on)$/i.test(value)) {
    return true
  }
  if (/^(?:false|no|off)$/i.test(value)) {
    return false
  }
  const parsedInt = parseGitConfigInt(value)
  if (parsedInt !== null) {
    return parsedInt !== 0
  }
  return fallbackOnInvalid
}

export type RepackConfigGuards = {
  optedOut: boolean
  preciousObjects: boolean
  hasRepackFilter: boolean
  multiPackIndexEnabled: boolean
  isPartialClone: boolean
}

// POSIX ERE for `git config --get-regexp -z` (no PCRE `(?:...)`; remote subsections may contain dots).
export const REPACK_CONFIG_REGEXP =
  '^(maintenance\\.auto|maintenance\\.geometric-repack\\.(auto|enabled)|gc\\.auto|gc\\.autopacklimit|gc\\.repackfilter|gc\\.repackfilterto|extensions\\.preciousobjects|core\\.multipackindex|extensions\\.partialclone|remote\\..+\\.(promisor|partialclonefilter))$'

/** Parse `--get-regexp -z` output using last-value-wins semantics across Git config scopes. */
export function parseRepackConfigGuards(configOutput: string): RepackConfigGuards {
  let maintenanceAuto = true
  let geometricAutoDisabled = false
  let geometricEnabled = true
  let gcAutoDisabled = false
  let autoPackLimitDisabled = false
  let repackFilter = false
  let repackFilterTo = false
  let preciousObjects = false
  let multiPackIndexEnabled = true
  let partialCloneExtension = false
  let hasPromisorRemoteConfig = false

  for (const record of configOutput.split('\0')) {
    if (!record) {
      continue
    }
    const separator = record.indexOf('\n')
    const rawKey = (separator === -1 ? record : record.slice(0, separator)).trim()
    const key = rawKey.toLowerCase()
    const value = separator === -1 ? null : record.slice(separator + 1).trim()
    if (key === 'maintenance.auto') {
      maintenanceAuto = parseGitConfigBool(value, false)
    } else if (key === 'maintenance.geometric-repack.auto') {
      // In Git `odb/source-files.c:884-887`, 0 disables geometric-repack while negative values mean always run.
      const parsed = parseGitConfigInt(value)
      geometricAutoDisabled = parsed === 0
    } else if (key === 'maintenance.geometric-repack.enabled') {
      geometricEnabled = parseGitConfigBool(value, false)
    } else if (key === 'gc.auto') {
      const parsed = parseGitConfigInt(value)
      gcAutoDisabled = parsed !== null && parsed <= 0
    } else if (key === 'gc.autopacklimit') {
      const parsed = parseGitConfigInt(value)
      autoPackLimitDisabled = parsed !== null && parsed <= 0
    } else if (key === 'gc.repackfilter') {
      repackFilter = Boolean(value)
    } else if (key === 'gc.repackfilterto') {
      repackFilterTo = Boolean(value)
    } else if (key === 'extensions.preciousobjects') {
      preciousObjects = parseGitConfigBool(value, true)
    } else if (key === 'core.multipackindex') {
      multiPackIndexEnabled = parseGitConfigBool(value, false)
    } else if (key === 'extensions.partialclone') {
      partialCloneExtension = Boolean(value)
    } else if (key.startsWith('remote.') && key.endsWith('.promisor')) {
      // Git's promisor registration is additive (`promisor-remote.c:126-154`): any true record registers the remote.
      if (parseGitConfigBool(value, true)) {
        hasPromisorRemoteConfig = true
      }
    } else if (key.startsWith('remote.') && key.endsWith('.partialclonefilter')) {
      // Any configured partialclonefilter key (even empty) triggers promisor remote registration in Git.
      hasPromisorRemoteConfig = true
    }
  }
  const isPartialClone = partialCloneExtension || hasPromisorRemoteConfig
  return {
    optedOut:
      !maintenanceAuto ||
      geometricAutoDisabled ||
      !geometricEnabled ||
      gcAutoDisabled ||
      autoPackLimitDisabled,
    preciousObjects,
    hasRepackFilter: repackFilter || repackFilterTo,
    multiPackIndexEnabled,
    isPartialClone
  }
}

/** Read user opt-outs using last-value-wins semantics; supports both `-z` and line-delimited `git config --get-regexp` output. */
export function isGitAutoMaintenanceDisabled(configOutput: string): boolean {
  let maintenanceAuto = true
  let gcAutoDisabled = false
  const applyEntry = (rawKey: string, value: string | null): void => {
    const key = rawKey.trim().toLowerCase()
    if (key === 'maintenance.auto') {
      maintenanceAuto = parseGitConfigBool(value, false)
    } else if (key === 'gc.auto') {
      const parsed = parseGitConfigInt(value)
      gcAutoDisabled = parsed !== null && parsed <= 0
    }
  }
  if (configOutput.includes('\0')) {
    for (const record of configOutput.split('\0')) {
      if (!record) {
        continue
      }
      const separator = record.indexOf('\n')
      applyEntry(
        separator === -1 ? record : record.slice(0, separator),
        separator === -1 ? null : record.slice(separator + 1).trim()
      )
    }
  } else {
    for (const rawLine of configOutput.split(/\r?\n/)) {
      if (!rawLine.trim()) {
        continue
      }
      // Check separator before trimming: `maintenance.auto ` encodes empty string (false), not valueless true.
      const separator = rawLine.search(/[ \t]/)
      applyEntry(
        separator === -1 ? rawLine : rawLine.slice(0, separator),
        separator === -1 ? null : rawLine.slice(separator + 1).trim()
      )
    }
  }
  return !maintenanceAuto || gcAutoDisabled
}

/** Remove legacy `GIT_CONFIG` (which redirects `git config` probes away from `.git/config` while `git maintenance` ignores it). */
export function withoutLegacyGitConfigEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env }
  for (const key of Object.keys(next)) {
    if (key.toUpperCase() === 'GIT_CONFIG') {
      delete next[key]
    }
  }
  return next
}

/** Build `git maintenance run --task=geometric-repack` args: pins `core.multiPackIndex`, coordinates via `objects/maintenance.lock`, never expires unreachable objects, never fetches, never writes bitmaps, and preserves `.keep` packs. */
export function buildGeometricMaintenanceArgs(multiPackIndexEnabled = true): string[] {
  return [
    '-c',
    `core.multiPackIndex=${multiPackIndexEnabled ? 'true' : 'false'}`,
    '-c',
    'gc.cruftPacks=true',
    '-c',
    'gc.pruneExpire=never',
    '-c',
    'repack.updateServerInfo=false',
    '-c',
    'repack.writeBitmaps=false',
    '-c',
    'pack.writeBitmaps=false',
    '-c',
    'repack.packKeptObjects=false',
    '-c',
    'pack.threads=1',
    '-c',
    'repack.cruftThreads=1',
    'maintenance',
    'run',
    '--task=geometric-repack',
    '--no-detach',
    '--quiet'
  ]
}

function pathLibFor(targetPath: string): typeof win32 | typeof posix {
  return isWindowsAbsolutePathLike(targetPath) ? win32 : posix
}

/** True when a custom `GIT_EXEC_PATH` override could mix helper versions behind `git --version`. */
export function hasCustomGitExecPath(env: NodeJS.ProcessEnv = process.env): boolean {
  return Object.entries(env).some(
    ([key, value]) => key.toUpperCase() === 'GIT_EXEC_PATH' && Boolean(value)
  )
}

/** True when `--git-path objects` resolves inside `<commonDir>/objects` (preserves Linux path case on WSL UNC shares). */
export function isDefaultObjectsPath(rawCommonDir: string, rawObjectsDir: string): boolean {
  const uncCommon = parseWslUncPath(rawCommonDir)
  const uncObjects = parseWslUncPath(rawObjectsDir)
  if (uncCommon || uncObjects) {
    if (!uncCommon || !uncObjects) {
      return false
    }
    if (uncCommon.distro.toLowerCase() !== uncObjects.distro.toLowerCase()) {
      return false
    }
    const normLinux = (value: string): string => posix.normalize(value).replace(/\/+$/, '')
    return normLinux(uncObjects.linuxPath) === normLinux(posix.join(uncCommon.linuxPath, 'objects'))
  }
  const isWin = isWindowsAbsolutePathLike(rawCommonDir) || isWindowsAbsolutePathLike(rawObjectsDir)
  const pathLib = isWin ? win32 : posix
  const normalize = (value: string): string => {
    const collapsed = pathLib.normalize(value).replace(/[\\/]+$/, '')
    return isWin ? collapsed.toLowerCase() : collapsed
  }
  return normalize(rawObjectsDir) === normalize(pathLib.join(rawCommonDir, 'objects'))
}

export function resolveCommonDirPath(
  repoPath: string,
  rawCommonDir: string,
  wslDistro: string | undefined
): string {
  const pathLib =
    isWindowsAbsolutePathLike(rawCommonDir) || isWindowsAbsolutePathLike(repoPath) ? win32 : posix
  const resolved = pathLib.isAbsolute(rawCommonDir)
    ? rawCommonDir
    : pathLib.resolve(repoPath, rawCommonDir)
  if (wslDistro && !isWslUncPath(resolved) && !isWindowsAbsolutePathLike(resolved)) {
    return toWindowsWslDrivePath(resolved) ?? toWindowsWslPath(resolved, wslDistro)
  }
  return resolved
}

/** Normalize a repository common directory so Windows `C:/...` and `C:\...` spellings share cache keys. */
export function normalizeRepoCommonDirKey(commonDir: string): string {
  const isWin = isWindowsAbsolutePathLike(commonDir) && !isWslUncPath(commonDir)
  const pathLib = isWin ? win32 : posix
  const normalized = pathLib.normalize(commonDir).replace(/[\\/]+$/, '')
  return isWin ? normalized.toLowerCase() : normalized
}

/** Skip repos with object alternates so `-l` never deletes local copies that only survive in a donor store. */
export async function hasRepoAlternates(commonDir: string): Promise<boolean> {
  const alternatesPath = pathLibFor(commonDir).join(commonDir, 'objects', 'info', 'alternates')
  try {
    const content = await readFile(alternatesPath, 'utf8')
    // Match Git `odb.c:154`: only column-0 `#` is a comment; leading spaces are literal path characters.
    return content
      .split('\n')
      .map((line) => line.replace(/\r$/, ''))
      .some((line) => line.length > 0 && !line.startsWith('#'))
  } catch (error) {
    return !isMissingPackIndexPath(error)
  }
}

/** True when Git's `objects/maintenance.lock` is already held by another maintenance run. */
export async function hasActiveMaintenanceLock(commonDir: string): Promise<boolean> {
  const lockPath = pathLibFor(commonDir).join(commonDir, 'objects', 'maintenance.lock')
  try {
    await stat(lockPath)
    return true
  } catch (error) {
    return !isMissingPackIndexPath(error)
  }
}

/** True when a fresh `gc.pid` exists (within Git's 12h freshness window) or cannot be checked cleanly. */
export async function hasActiveGcPid(commonDir: string, nowMs = Date.now()): Promise<boolean> {
  const pidPath = pathLibFor(commonDir).join(commonDir, 'gc.pid')
  try {
    const info = await stat(pidPath)
    return nowMs - info.mtimeMs <= GC_PID_FRESHNESS_MS
  } catch (error) {
    return !isMissingPackIndexPath(error)
  }
}
