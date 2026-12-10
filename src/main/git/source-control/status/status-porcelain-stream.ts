import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { StatusPorcelainParser } from '../../../../shared/git/status/git-status-porcelain-parser'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { DEFAULT_GIT_MAX_BUFFER } from '../../command-runner/git-exec-options'
import type { StampedGitConfig } from '../input-stamps/stamped-git-config'
import type { GetStatusOptions } from './get-status-options'
import { listUntrackedDirectoryFiles, readUntrackedScan } from './status-untracked-directories'

/** Failed reads keep the rows parsed before Git failed; `error` carries the failure, including aborts. */
export type StatusPorcelainRead = {
  parser: StatusPorcelainParser
  stoppedEarly: boolean
  error?: unknown
}

// Keep non-ASCII paths readable instead of Git's octal escapes.
const STATUS_ARGS = ['-c', 'core.quotePath=false', 'status', '--porcelain=v2', '--branch']
// Override status.showUntrackedFiles so the probe read lists untracked files in every configuration.
const NORMAL_UNTRACKED_STATUS_ARGS = [...STATUS_ARGS, '--untracked-files=normal']
const ALL_UNTRACKED_FILES_ARG = '--untracked-files=all'

/** When each worktree's expansion last fell back to -uall, so polls skip a configured scan they would discard. */
const expansionFallbackAtMs = new BoundedMap<string, number>({ maxEntries: 256 })
/** Worktrees that ever reported collapsed untracked directories, so later reads consult config first. */
const expansionNeeded = new BoundedMap<string, true>({ maxEntries: 256 })
// Expansion fallbacks (many or out-of-cwd directories) tend to persist; retry the cheap scan only occasionally.
const EXPANSION_FALLBACK_RETRY_MS = 60_000

/** Rollback switch: `ORCA_GIT_STATUS_UNTRACKED_EXPANSION=0` restores the plain `-uall` scan. */
function isUntrackedExpansionEnabled(): boolean {
  return process.env.ORCA_GIT_STATUS_UNTRACKED_EXPANSION !== '0'
}

/**
 * Stream porcelain v2 status listing every untracked file as `-uall` does; never rejects.
 * Untracked rows at or inside `sharedLinks` are dropped before the cap counts them.
 */
export async function readStatusPorcelain(
  worktreePath: string,
  options: GetStatusOptions,
  limit: number,
  sharedLinks: readonly string[],
  readConfig?: () => Promise<StampedGitConfig | null>
): Promise<StatusPorcelainRead> {
  // Git never uses the untracked cache when it also collects ignored paths.
  if (options.includeIgnored) {
    return streamAllUntracked(worktreePath, options, limit, sharedLinks, ['--ignored=matching'])
  }
  const worktreeKey = JSON.stringify([worktreePath, options.wslDistro ?? ''])
  const fallbackAtMs = expansionFallbackAtMs.get(worktreeKey)
  if (
    !isUntrackedExpansionEnabled() ||
    (fallbackAtMs !== undefined && performance.now() - fallbackAtMs < EXPANSION_FALLBACK_RETRY_MS)
  ) {
    return streamAllUntracked(worktreePath, options, limit, sharedLinks)
  }
  if (expansionNeeded.get(worktreeKey) === undefined) {
    // A scan with no collapsed directories is already the full answer, so clean repositories read no config.
    const read = await streamStatusPorcelain(
      NORMAL_UNTRACKED_STATUS_ARGS,
      worktreePath,
      options,
      limit,
      sharedLinks
    )
    if (read.error !== undefined || read.parser.untrackedDirectoryPaths().length === 0) {
      return read
    }
    expansionNeeded.set(worktreeKey, true)
    const scan = await readUntrackedScan(worktreePath, options, readConfig)
    if (scan === 'configured-all') {
      // The repository asks for every untracked file itself; the normal-mode probe predates that answer.
      return streamStatusPorcelain(STATUS_ARGS, worktreePath, options, limit, sharedLinks)
    }
    if (scan === 'uall') {
      return streamAllUntracked(worktreePath, options, limit, sharedLinks)
    }
    return finishUntrackedExpansion(read, worktreePath, options, limit, sharedLinks, worktreeKey)
  }
  // -uall bypasses the untracked cache unless configured, so scan in the configured mode and list only collapsed rows.
  const scan = await readUntrackedScan(worktreePath, options, readConfig)
  if (scan === 'uall') {
    return streamAllUntracked(worktreePath, options, limit, sharedLinks)
  }
  const read = await streamStatusPorcelain(STATUS_ARGS, worktreePath, options, limit, sharedLinks)
  if (read.error !== undefined || scan === 'configured-all') {
    return read
  }
  if (read.parser.untrackedDirectoryPaths().length === 0) {
    // Nothing expands any more; the next read can use the cheaper probe.
    expansionNeeded.delete(worktreeKey)
    return read
  }
  return finishUntrackedExpansion(read, worktreePath, options, limit, sharedLinks, worktreeKey)
}

async function finishUntrackedExpansion(
  read: StatusPorcelainRead,
  worktreePath: string,
  options: GetStatusOptions,
  limit: number,
  sharedLinks: readonly string[],
  worktreeKey: string
): Promise<StatusPorcelainRead> {
  const expanded = await expandUntrackedDirectories(read, worktreePath, options, limit, sharedLinks)
  if (expanded) {
    expansionFallbackAtMs.delete(worktreeKey)
    return expanded
  }
  if (!options.signal?.aborted) {
    expansionFallbackAtMs.set(worktreeKey, performance.now())
  }
  return streamAllUntracked(worktreePath, options, limit, sharedLinks)
}

/** Null asks for a `-uall` rescan. */
async function expandUntrackedDirectories(
  read: StatusPorcelainRead,
  worktreePath: string,
  options: GetStatusOptions,
  limit: number,
  sharedLinks: readonly string[]
): Promise<StatusPorcelainRead | null> {
  const directories = read.parser.untrackedDirectoryPaths()
  if (directories.length === 0) {
    return read
  }
  let filesByDirectory: Map<string, string[]> | null
  try {
    filesByDirectory = await listUntrackedDirectoryFiles(
      worktreePath,
      directories,
      limit === 0 ? 0 : limit + 1,
      options,
      sharedLinks
    )
  } catch (error) {
    return options.signal?.aborted ? { ...read, stoppedEarly: false, error } : null
  }
  if (!filesByDirectory) {
    return null
  }
  const exceeded = read.parser.expandUntrackedDirectories(filesByDirectory, limit)
  // A capped scan that no longer exceeds the cap cannot know the rows past Git's stop point.
  if (read.stoppedEarly && !exceeded) {
    return null
  }
  return { parser: read.parser, stoppedEarly: exceeded }
}

function streamAllUntracked(
  worktreePath: string,
  options: GetStatusOptions,
  limit: number,
  sharedLinks: readonly string[],
  extraArgs: readonly string[] = []
): Promise<StatusPorcelainRead> {
  return streamStatusPorcelain(
    [...STATUS_ARGS, ALL_UNTRACKED_FILES_ARG, ...extraArgs],
    worktreePath,
    options,
    limit,
    sharedLinks
  )
}

async function streamStatusPorcelain(
  args: string[],
  worktreePath: string,
  options: GetStatusOptions,
  limit: number,
  sharedLinks: readonly string[]
): Promise<StatusPorcelainRead> {
  // Bound streaming status so huge unignored folders cannot exhaust process memory. Skipped shared-link
  // rows are never stored, so only the bytes of kept rows count toward the stdout budget.
  const parser = new StatusPorcelainParser(sharedLinks)
  let receivedBytes = 0
  try {
    const statusArgs =
      options.includeUpstreamStatus === false ? [...args, '--no-ahead-behind'] : args
    const result = await gitStreamStdout(statusArgs, {
      cwd: worktreePath,
      wslDistro: options.wslDistro,
      admissionTier: options.admissionTier,
      preferWslDirectGit: true,
      // Read-only polls must not compete with terminal Git for index.lock.
      optionalLocksDisabled: true,
      signal: options.signal,
      maxBuffer: Number.MAX_SAFE_INTEGER,
      maxStderrBuffer: DEFAULT_GIT_MAX_BUFFER,
      onStdout: (chunk) => {
        receivedBytes += Buffer.byteLength(chunk)
        const stop = parser.update(chunk, limit)
        if (!stop && receivedBytes - parser.skippedBytes > DEFAULT_GIT_MAX_BUFFER) {
          throw new Error('git stdout exceeded maxBuffer.')
        }
        return stop
      }
    })
    if (!result.stoppedEarly) {
      parser.finish()
    }
    return { parser, stoppedEarly: result.stoppedEarly }
  } catch (error) {
    return { parser, stoppedEarly: false, error }
  }
}
