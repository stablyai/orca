import { readFile, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import {
  isWslUncPath,
  parseWslUncPath,
  toWindowsWslDrivePath,
  toWindowsWslPath
} from '../../../../shared/file-access/wsl-paths'
import { isFileMissing } from '../../../../shared/errors/errno-code'

export {
  REPACK_CONFIG_PROBE_REGEXP,
  isGitAutoMaintenanceDisabled,
  parseGitConfigInt,
  parseRepackConfigGuards,
  parseRepackConfigWithOrigins,
  withoutLegacyGitConfigEnv,
  type RepackConfigGuards
} from './repo-pack-repack-config'

// Git 2.56.0 fixed concurrent MIDX readers returning missing objects when geometric repack deletes packs.
export const GEOMETRIC_MAINTENANCE_MIN_VERSION = [2, 56] as const
// Match Git's 12-hour gc.pid freshness limit (`builtin/gc.c:463`).
const GC_PID_FRESHNESS_MS = 12 * 60 * 60_000

export function supportsGeometricMaintenance(versionOutput: string): boolean {
  // Require a complete stable major.minor.patch token (allows vendor suffixes like `.windows.1` or `(Apple Git-...)`, rejects `-rc`, `.GIT`, truncated `2.56`).
  const match = /^git version (\d+)\.(\d+)\.(\d+)(?:\.(?:windows|vfs)\.\d+)?(?:$|[ \t])/.exec(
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

/** Normalize a repository common directory so Windows `C:/...` and `C:\...` spellings share cache keys while preserving Linux case on WSL UNC shares. */
export function normalizeRepoCommonDirKey(commonDir: string): string {
  const unc = parseWslUncPath(commonDir)
  if (unc) {
    const linuxNorm = posix.normalize(unc.linuxPath).replace(/\/+$/, '') || '/'
    return `wsl:${unc.distro.toLowerCase()}:${linuxNorm}`
  }
  const isWin = isWindowsAbsolutePathLike(commonDir)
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
    return !isFileMissing(error)
  }
}

/** True when Git's `objects/maintenance.lock` is already held by another maintenance run. */
export async function hasActiveMaintenanceLock(
  commonDir: string,
  /** Receives how long the lock has been held. */
  facts?: { lockAgeMs?: number }
): Promise<boolean> {
  const lockPath = pathLibFor(commonDir).join(commonDir, 'objects', 'maintenance.lock')
  try {
    const { mtimeMs } = await stat(lockPath)
    if (facts) {
      facts.lockAgeMs = Math.max(0, Date.now() - mtimeMs)
    }
    return true
  } catch (error) {
    return !isFileMissing(error)
  }
}

/** True when a fresh `gc.pid` exists (within Git's 12h freshness window) or cannot be checked cleanly. */
export async function hasActiveGcPid(commonDir: string, nowMs = Date.now()): Promise<boolean> {
  const pidPath = pathLibFor(commonDir).join(commonDir, 'gc.pid')
  try {
    const info = await stat(pidPath)
    return nowMs - info.mtimeMs <= GC_PID_FRESHNESS_MS
  } catch (error) {
    return !isFileMissing(error)
  }
}
