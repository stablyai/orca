import { gitOptionalLocksDisabledEnv } from '../../command-runner/git-environment/git-process-env'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { readStampedGitConfig, type StampedGitConfigKey } from '../input-stamps/stamped-git-config'
import type { GetStatusOptions } from './get-status-options'
import { bulkPathspecCommands } from '../git-pathspec'

/**
 * How to get every untracked file: `expand` lists configured-mode `? dir/` rows, `configured-all` needs nothing,
 * `uall` passes `-uall` (mode `no`, cache not opted in, network checkout, unreadable config).
 */
export type UntrackedScan = 'expand' | 'configured-all' | 'uall'

const LIST_OTHER_FILES_ARGS = ['ls-files', '--others', '--exclude-standard', '-z', '--']

export async function readStatusScanConfig(
  worktreePath: string,
  options: GetStatusOptions
): Promise<{ untracked: UntrackedScan; builtinFsmonitor: boolean }> {
  // Network-share mtimes cannot vouch for the cache; unstampable (WSL) config would cost a read per poll.
  const config = isUncPath(worktreePath) ? null : await readStampedGitConfig(worktreePath, options)
  if (!config) {
    return { untracked: 'uall', builtinFsmonitor: false }
  }
  return {
    untracked: untrackedScan(config.values),
    builtinFsmonitor: isGitTrue(config.values.get('core.fsmonitor')?.toLowerCase() ?? '')
  }
}

/** Git's untracked cache only serves scans in its stored mode, which follows `status.showUntrackedFiles`. */
function untrackedScan(values: ReadonlyMap<StampedGitConfigKey, string>): UntrackedScan {
  const mode = values.get('status.showuntrackedfiles')?.trim().toLowerCase() ?? 'normal'
  if (mode === 'all') {
    return 'configured-all'
  }
  // Without a cache the configured scan costs as much as -uall, so the extra listing would be pure overhead.
  return !isGitFalse(mode) && isUntrackedCacheEnabled(values) ? 'expand' : 'uall'
}

/** Git's default `keep` only reuses a cache someone already built, so count only an explicit opt-in. */
function isUntrackedCacheEnabled(values: ReadonlyMap<StampedGitConfigKey, string>): boolean {
  const cache = values.get('core.untrackedcache')?.trim().toLowerCase()
  if (cache !== undefined && cache !== 'keep') {
    return isGitTrue(cache)
  }
  // feature.manyFiles turns the cache on unless core.untrackedCache says otherwise.
  const manyFiles = values.get('feature.manyfiles')?.trim().toLowerCase()
  return manyFiles !== undefined && isGitTrue(manyFiles)
}

function isGitTrue(value: string): boolean {
  return ['yes', 'true', 'on'].includes(value) || (/^[+-]?\d+$/.test(value) && Number(value) !== 0)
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
    env: gitOptionalLocksDisabledEnv(),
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
