import { stat } from 'node:fs/promises'
import * as path from 'node:path'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { LEGACY_GIT_STATUS_LIMIT } from '#shared/git/status/git-status-limit'
import { StatusPorcelainParser } from '../../../../shared/git/status/git-status-porcelain-parser'
import { isIncompleteChildOutput } from '../../../../shared/process-streams/bounded-child-output-drain'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitReadOptionsForWorktree } from '../../command-runner/git-runtime-options'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import {
  DEFAULT_GIT_MAX_BUFFER,
  type GitStreamOptions
} from '../../command-runner/git-exec-options'
import type { GetStatusOptions } from './get-status-options'
import type { StampedGitConfig } from '../input-stamps/stamped-git-config'
import { resolveGitDir } from '../resolve-git-dir'
import {
  isGitConfigTrue,
  listUntrackedDirectoryFiles,
  readStatusStampedGitConfig,
  resolveUntrackedScan
} from './status-untracked-directories'

/** Failed reads keep the rows parsed before Git failed; `error` carries the failure, including aborts. */
export type StatusPorcelainRead = {
  parser: StatusPorcelainParser
  stoppedEarly: boolean
  error?: unknown
  /** Stamped config already read for untracked expansion; undefined when this path did not read it. */
  stampedConfig?: StampedGitConfig | null
}

type PorcelainScanOptions = GetStatusOptions & Pick<GitStreamOptions, 'useConfiguredFsmonitor'>

// Keep non-ASCII paths readable instead of Git's octal escapes.
const STATUS_ARGS = ['-c', 'core.quotePath=false', 'status', '--porcelain=v2', '--branch']
const ALL_UNTRACKED_FILES_ARG = '--untracked-files=all'

/** When each worktree's expansion last fell back to -uall, so polls skip a configured scan they would discard. */
const expansionFallbackAtMs = new BoundedMap<string, number>({ maxEntries: 256 })
// Expansion fallbacks (many or out-of-cwd directories) tend to persist; retry the cheap scan only occasionally.
const EXPANSION_FALLBACK_RETRY_MS = 60_000

/** Rollback switch: `ORCA_GIT_STATUS_UNTRACKED_EXPANSION=0` restores the plain `-uall` scan. */
function isUntrackedExpansionEnabled(): boolean {
  return process.env.ORCA_GIT_STATUS_UNTRACKED_EXPANSION !== '0'
}

async function hasRunningFsmonitor(
  worktreePath: string,
  options: GetStatusOptions,
  config: StampedGitConfig
): Promise<boolean> {
  // Git keeps the daemon's socket in the gitdir, except on Windows and network checkouts (which need allowRemote).
  if (
    process.platform !== 'win32' &&
    !isGitConfigTrue(config.values.get('fsmonitor.allowremote'))
  ) {
    const socketPath = path.join(
      await resolveGitDir(worktreePath, options),
      'fsmonitor--daemon.ipc'
    )
    if (!(await stat(socketPath).catch(() => null))) {
      return false
    }
  }
  try {
    await gitExecFileAsync(['fsmonitor--daemon', 'status'], {
      ...gitReadOptionsForWorktree(worktreePath, options),
      timeout: 1000
    })
    return true
  } catch {
    return false
  }
}

/**
 * Stream porcelain v2 status listing every untracked file as `-uall` does; never rejects.
 * Untracked rows at or inside `sharedLinks` are dropped before the cap counts them.
 */
export async function readStatusPorcelain(
  worktreePath: string,
  options: GetStatusOptions,
  limit: number,
  sharedLinks: readonly string[]
): Promise<StatusPorcelainRead> {
  const worktreeKey = JSON.stringify([worktreePath, options.wslDistro ?? ''])
  const fallbackAtMs = expansionFallbackAtMs.get(worktreeKey)
  // Git never uses the untracked cache when it also collects ignored paths.
  const forceAll =
    options.includeIgnored ||
    !isUntrackedExpansionEnabled() ||
    (fallbackAtMs !== undefined && performance.now() - fallbackAtMs < EXPANSION_FALLBACK_RETRY_MS)
  // Only periodic refreshes of a viewed checkout reuse line stats; cleanup sweeps must not probe every checkout.
  const periodicRefresh = options.admissionTier === 'background' && options.reuseLineStats === true
  const stampedConfig =
    forceAll && !periodicRefresh
      ? undefined
      : await readStatusStampedGitConfig(worktreePath, options)
  // Probe on every refresh: status restarts a stopped daemon, so a remembered answer could revive one.
  const reuseFsmonitor =
    periodicRefresh &&
    stampedConfig &&
    isGitConfigTrue(stampedConfig.values.get('core.fsmonitor')) &&
    // Status also runs inside each submodule, where it could start another daemon.
    !stampedConfig.hasSubmodules &&
    (await hasRunningFsmonitor(worktreePath, options, stampedConfig))
  const scanOptions: PorcelainScanOptions = reuseFsmonitor
    ? { ...options, useConfiguredFsmonitor: true }
    : options
  const streamAllUntracked = async (): Promise<StatusPorcelainRead> => {
    const ignoredArgs = options.includeIgnored ? ['--ignored=matching'] : []
    const args = [...STATUS_ARGS, ALL_UNTRACKED_FILES_ARG, ...ignoredArgs]
    const read = await streamStatusPorcelain(args, worktreePath, scanOptions, limit, sharedLinks)
    return { ...read, stampedConfig }
  }
  // -uall bypasses the untracked cache unless configured, so scan in the configured mode and list only collapsed rows.
  const scan = forceAll ? 'uall' : resolveUntrackedScan(stampedConfig ?? null)
  if (scan === 'uall') {
    return streamAllUntracked()
  }
  const read = await streamStatusPorcelain(
    STATUS_ARGS,
    worktreePath,
    scanOptions,
    limit,
    sharedLinks
  )
  if (read.error !== undefined || scan === 'configured-all') {
    return { ...read, stampedConfig }
  }
  const expanded = await expandUntrackedDirectories(read, worktreePath, options, limit, sharedLinks)
  if (expanded) {
    expansionFallbackAtMs.delete(worktreeKey)
    return { ...expanded, stampedConfig }
  }
  if (!options.signal?.aborted) {
    expansionFallbackAtMs.set(worktreeKey, performance.now())
  }
  return streamAllUntracked()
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

async function streamStatusPorcelain(
  args: string[],
  worktreePath: string,
  options: PorcelainScanOptions,
  limit: number,
  sharedLinks: readonly string[]
): Promise<StatusPorcelainRead> {
  const result = await collectStatusPorcelain(args, worktreePath, options, limit, sharedLinks)
  // The next launch can use fresh pipes. Rebuild the parser so only one attempt contributes rows.
  return isIncompleteChildOutput(result.error) && !options.signal?.aborted
    ? collectStatusPorcelain(args, worktreePath, options, limit, sharedLinks)
    : result
}

async function collectStatusPorcelain(
  args: string[],
  worktreePath: string,
  options: PorcelainScanOptions,
  limit: number,
  sharedLinks: readonly string[]
): Promise<StatusPorcelainRead> {
  // Bound streaming status so huge unignored folders cannot exhaust process memory. Skipped shared-link
  // rows are never stored, so only the bytes of kept rows count toward the stdout budget.
  const parser = new StatusPorcelainParser(sharedLinks)
  let receivedBytes = 0
  try {
    const result = await gitStreamStdout(args, {
      cwd: worktreePath,
      wslDistro: options.wslDistro,
      admissionTier: options.admissionTier,
      useConfiguredFsmonitor: options.useConfiguredFsmonitor,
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
          // Long escaped paths can fill the byte budget before the new row cap.
          if (limit > 0 && parser.statusLength > LEGACY_GIT_STATUS_LIMIT) {
            return true
          }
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
