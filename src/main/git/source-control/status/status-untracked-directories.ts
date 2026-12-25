import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import {
  readStampedGitConfig,
  type StampedGitConfig,
  type StampedGitConfigKey
} from '../input-stamps/stamped-git-config'
import type { GetStatusOptions } from './get-status-options'
import { bulkPathspecCommands } from '../git-pathspec'

/**
 * How to get every untracked file: `expand` lists configured-mode `? dir/` rows, `configured-all` needs nothing,
 * `uall` passes `-uall` (mode `no`, cache not opted in, network checkout, unreadable config).
 */
export type UntrackedScan = 'expand' | 'configured-all' | 'uall'

const LIST_OTHER_FILES_ARGS = ['ls-files', '--others', '--exclude-standard', '-z', '--']

/** Network-share mtimes cannot vouch for the cache; unstampable (WSL) config would cost a read per poll. */
export function readStatusStampedGitConfig(
  worktreePath: string,
  options: GetStatusOptions
): Promise<StampedGitConfig | null> {
  return isUncPath(worktreePath)
    ? Promise.resolve(null)
    : readStampedGitConfig(worktreePath, options)
}

/** Git's untracked cache only serves scans in its stored mode, which follows `status.showUntrackedFiles`. */
export function resolveUntrackedScan(config: StampedGitConfig | null): UntrackedScan {
  if (!config) {
    return 'uall'
  }
  const mode = config.values.get('status.showuntrackedfiles')?.trim().toLowerCase() ?? 'normal'
  if (mode === 'all') {
    return 'configured-all'
  }
  // Without a cache the configured scan costs as much as -uall, so the extra listing would be pure overhead.
  return !isGitFalse(mode) && isUntrackedCacheEnabled(config.values) ? 'expand' : 'uall'
}

/** Git's default `keep` only reuses a cache someone already built, so count only an explicit opt-in. */
function isUntrackedCacheEnabled(values: ReadonlyMap<StampedGitConfigKey, string>): boolean {
  const cache = values.get('core.untrackedcache')?.trim().toLowerCase()
  if (cache !== undefined && cache !== 'keep') {
    return isGitConfigTrue(cache)
  }
  // feature.manyFiles turns the cache on unless core.untrackedCache says otherwise.
  const manyFiles = values.get('feature.manyfiles')
  return isGitConfigTrue(manyFiles)
}

export function isGitConfigTrue(value: string | undefined): boolean {
  if (value === undefined) {
    return false
  }
  const trimmed = value.trim().toLowerCase()
  return (
    ['yes', 'true', 'on'].includes(trimmed) || (/^[+-]?\d+$/.test(trimmed) && Number(trimmed) !== 0)
  )
}

/** Reuse the stamped config read during porcelain scanning; otherwise read alongside follow-up probes. */
export function readIgnoreCaseForStatus(
  worktreePath: string,
  options: GetStatusOptions,
  statusSucceeded: boolean,
  porcelainStampedConfig: StampedGitConfig | null | undefined
): Promise<boolean> {
  if (!statusSucceeded || options.signal?.aborted) {
    return Promise.resolve(false)
  }
  const configPromise =
    porcelainStampedConfig !== undefined
      ? Promise.resolve(porcelainStampedConfig)
      : readStatusStampedGitConfig(worktreePath, options).catch(() => null)
  return configPromise.then((config) => isGitConfigTrue(config?.values.get('core.ignorecase')))
}

function isUncPath(worktreePath: string): boolean {
  return worktreePath.startsWith('\\\\') || worktreePath.startsWith('//')
}

/** Git's boolean false spellings; newer Git also accepts them for `status.showUntrackedFiles` (= `no`). */
function isGitFalse(value: string): boolean {
  return ['no', 'false', 'off'].includes(value) || (/^[+-]?\d+$/.test(value) && Number(value) === 0)
}

/**
 * List the files `-uall` would report under collapsed `? dir/` rows, keyed by row; null asks for a `-uall` rescan.
 * Stops after `maxPaths` (0 = unbounded): the k-th listed file lands at row k or later, past any cap.
 * `sharedLinks` are excluded so Git never walks into them (a junction's whole tree on Windows).
 */
export async function listUntrackedDirectoryFiles(
  worktreePath: string,
  directories: readonly string[],
  maxPaths: number,
  options: GetStatusOptions,
  sharedLinks: readonly string[]
): Promise<Map<string, string[]> | null> {
  // Rows outside cwd (status run from a subdirectory) cannot be listed relative to it.
  if (directories.some((dir) => dir.startsWith('./') || dir.startsWith('../'))) {
    return null
  }
  const commands = bulkPathspecCommands(
    [...LIST_OTHER_FILES_ARGS, ...sharedLinks.map((link) => `:(exclude,literal)${link}`)],
    directories,
    worktreePath,
    options.wslDistro ? { wslDistro: options.wslDistro } : {}
  )
  // Each extra chunk rereads the index; that many directories favour one -uall scan.
  if (commands.length !== 1) {
    return null
  }
  const filesByDirectory = new Map<string, string[]>(directories.map((dir) => [dir, []]))
  let listed = 0
  const addPath = (filePath: string): boolean => {
    const files = filesByDirectory.get(owningDirectory(filePath, filesByDirectory))
    if (files) {
      files.push(filePath)
      listed += 1
    }
    return maxPaths !== 0 && listed >= maxPaths
  }
  let carry = ''
  const result = await gitStreamStdout(commands[0], {
    cwd: worktreePath,
    wslDistro: options.wslDistro,
    admissionTier: options.admissionTier,
    preferWslDirectGit: true,
    signal: options.signal,
    onStdout: (chunk) => {
      const records = (carry + chunk).split('\0')
      carry = records.pop() ?? ''
      return records.some((filePath) => filePath.length > 0 && addPath(filePath))
    }
  })
  if (!result.stoppedEarly && carry.length > 0) {
    addPath(carry)
  }
  // A row status just reported cannot be empty unless only excluded links fill it; otherwise trust
  // -uall over a race or an older Git's listing quirk.
  const isUnexplainedEmpty = ([directory, files]: [string, string[]]): boolean =>
    files.length === 0 && !sharedLinks.some((link) => link.startsWith(directory))
  if (!result.stoppedEarly && [...filesByDirectory].some(isUnexplainedEmpty)) {
    return null
  }
  return filesByDirectory
}

/** Status rows never nest, so at most one prefix matches; a nested repository lists as the directory itself. */
function owningDirectory(filePath: string, directories: ReadonlyMap<string, unknown>): string {
  for (let end = filePath.lastIndexOf('/'); end >= 0; end = filePath.lastIndexOf('/', end - 1)) {
    const prefix = filePath.slice(0, end + 1)
    if (directories.has(prefix)) {
      return prefix
    }
    if (end === 0) {
      break
    }
  }
  return ''
}
