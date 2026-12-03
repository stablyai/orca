import type { GitStatusEntry } from '../../../../shared/git/status/git-status-types'
import { collectGitStatusLineStatInputs } from '../../../../shared/git/status/git-status-line-stat-inputs'
import {
  applyLineStats,
  collectUntrackedAdditions,
  parseNumstat,
  type GitLineStats
} from '../../../../shared/git/status/git-uncommitted-line-stats'

import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { extractExecError } from '../../command-runner/process-capture/exec-error'
import { gitOptionalLocksDisabledEnv } from '../../command-runner/git-environment/git-process-env'
import { resolveWorktreeFilesystemPath } from '../worktree-filesystem-path'
import { settledNumstatCache } from '../git-read-cache-invalidation'
import { readStampedGitConfig, type StampedGitConfig } from '../input-stamps/stamped-git-config'
import { addGitattributesStampPaths } from '../input-stamps/gitattributes-stamp-paths'
import { readWorktreePathsDiffStamp } from '../input-stamps/worktree-diff-stamp'
import { GIT_STATUS_LINE_STATS_CACHE_MAX_AGE_MS } from '../../../../shared/git/status/git-status-line-stats-cache'
import { getStatusLineStatsCacheKey } from './status-branch-line-total-input'

// Git aborts the whole diff on a file it cannot read (a Windows sharing lock, POSIX permissions).
const UNREADABLE_PATH_PATTERN = /^fatal: cannot hash (.+?)\r?$/m
const MAX_UNREADABLE_PATH_EXCLUSIONS = 8

// Keeps a held lock to one Git run per poll until the next re-probe.
const UNREADABLE_PATH_MEMORY_MS = GIT_STATUS_LINE_STATS_CACHE_MAX_AGE_MS
const MAX_REMEMBERED_UNREADABLE_PASSES = 64

/** A numstat pass; `complete` is false when unreadable paths were excluded, so it must not be cached. */
type NumstatPass = { stats: Map<string, GitLineStats>; complete: boolean }

const rememberedUnreadablePaths = new Map<string, { paths: string[]; storedAt: number }>()

function recallUnreadablePaths(key: string, now: number): { paths: string[]; storedAt: number } {
  const remembered = rememberedUnreadablePaths.get(key)
  if (!remembered || now - remembered.storedAt >= UNREADABLE_PATH_MEMORY_MS) {
    rememberedUnreadablePaths.delete(key)
    return { paths: [], storedAt: now }
  }
  return { paths: [...remembered.paths], storedAt: remembered.storedAt }
}

function rememberUnreadablePaths(key: string, paths: string[], storedAt: number): void {
  rememberedUnreadablePaths.delete(key)
  if (paths.length === 0) {
    return
  }
  rememberedUnreadablePaths.set(key, { paths, storedAt })
  if (rememberedUnreadablePaths.size > MAX_REMEMBERED_UNREADABLE_PASSES) {
    const oldest = rememberedUnreadablePaths.keys().next().value
    if (oldest !== undefined) {
      rememberedUnreadablePaths.delete(oldest)
    }
  }
}

async function runNumstat(
  worktreePath: string,
  cached: boolean,
  detectRenames: boolean,
  entries: readonly GitStatusEntry[],
  options: GitRuntimeOptions = {}
): Promise<NumstatPass | null> {
  const area = cached ? 'staged' : 'unstaged'
  const memoryKey = JSON.stringify([getStatusLineStatsCacheKey(worktreePath, options), area])
  const recalled = recallUnreadablePaths(memoryKey, performance.now())
  // Only exclude current non-rename rows; excluding a rename end or a stale path could re-pair renames.
  const renamePairs = new Set<string>()
  const renameEnds = new Set<string>()
  const rowPaths = new Set<string>()
  for (const entry of entries) {
    if (entry.area === area) {
      rowPaths.add(entry.path)
      if (entry.status === 'renamed' && entry.oldPath !== undefined) {
        renamePairs.add(JSON.stringify([entry.oldPath, entry.path]))
        renameEnds.add(entry.path).add(entry.oldPath)
      }
    }
  }
  const isExcludableRow = (rowPath: string): boolean =>
    rowPaths.has(rowPath) && !renameEnds.has(rowPath)
  const excluded = recalled.paths.filter(isExcludableRow)
  const { storedAt } = recalled
  for (;;) {
    try {
      const { stdout } = await gitExecFileAsync(
        [
          '-c',
          'core.quotePath=false',
          '-c',
          'diff.autoRefreshIndex=false',
          'diff',
          '-z',
          ...(cached ? ['--cached'] : []),
          '--numstat',
          detectRenames ? '-M' : '--no-renames',
          ...(excluded.length > 0
            ? ['--', ...excluded.map((excludedPath) => `:(top,exclude,literal)${excludedPath}`)]
            : [])
        ],
        {
          ...gitReadOptionsForWorktree(worktreePath, options),
          env: gitOptionalLocksDisabledEnv()
        }
      )
      rememberUnreadablePaths(memoryKey, excluded, storedAt)
      const diffRenamePairs = new Set<string>()
      const stats = parseNumstat(stdout, (source, destination) =>
        diffRenamePairs.add(JSON.stringify([source, destination]))
      )
      if (excluded.length === 0) {
        return { stats, complete: true }
      }
      // Fewer rename candidates can make Git pair files differently from status; then counts are unreliable.
      const samePairing =
        diffRenamePairs.size === renamePairs.size &&
        [...diffRenamePairs].every((pair) => renamePairs.has(pair))
      return samePairing ? { stats, complete: false } : null
    } catch (error) {
      // Propagate cancellation; ordinary numstat failures may degrade to uncounted rows.
      if (options.signal?.aborted) {
        throw error
      }
      // gitExecFileAsync pins Git's messages to English, so the stderr pattern is locale-independent.
      const unreadablePath =
        UNREADABLE_PATH_PATTERN.exec(extractExecError(error).stderr)?.[1] ?? null
      if (
        unreadablePath === null ||
        !isExcludableRow(unreadablePath) ||
        excluded.includes(unreadablePath)
      ) {
        // null marks the pass incomplete and uncacheable; an empty map would imply success.
        return null
      }
      if (excluded.length >= MAX_UNREADABLE_PATH_EXCLUSIONS) {
        rememberUnreadablePaths(memoryKey, excluded, storedAt)
        return null
      }
      excluded.push(unreadablePath)
    }
  }
}

// Statting more files than this costs about as much as the numstat it would skip.
const MAX_STAMPED_PATHS = 512

/** Rollback switch: `ORCA_GIT_STATUS_NUMSTAT_REUSE=0` recomputes every numstat pass. */
function isNumstatReuseEnabled(): boolean {
  return process.env.ORCA_GIT_STATUS_NUMSTAT_REUSE !== '0'
}

/** Unstaged working files (unlisted ones would be status rows) plus every `.gitattributes` that applies; null if unstampable. */
function numstatStampPaths(entries: readonly GitStatusEntry[], cached: boolean): string[] | null {
  const area = cached ? 'staged' : 'unstaged'
  const workingPaths: string[] = []
  const attributePaths = new Set<string>(['.gitattributes'])
  for (const entry of entries) {
    if (entry.area !== area) {
      continue
    }
    // A gitlink's numstat follows the submodule's HEAD, which no parent file stamps.
    if (!cached && entry.submodule) {
      return null
    }
    for (const entryPath of entry.oldPath === undefined
      ? [entry.path]
      : [entry.path, entry.oldPath]) {
      if (!cached) {
        workingPaths.push(entryPath)
      }
      addGitattributesStampPaths(attributePaths, entryPath)
    }
    if (workingPaths.length + attributePaths.size > MAX_STAMPED_PATHS) {
      return null
    }
  }
  return [...workingPaths, ...attributePaths]
}

/** Reuse a numstat pass while HEAD, index, config, attributes and stamped working files are provably unchanged. */
async function readNumstatThroughSettledCache(
  worktreePath: string,
  cached: boolean,
  detectRenames: boolean,
  entries: readonly GitStatusEntry[],
  configRead: Promise<StampedGitConfig | null>,
  options: GitRuntimeOptions
): Promise<NumstatPass | null> {
  const readGeneration = settledNumstatCache.beginRead()
  const stampPaths = numstatStampPaths(entries, cached)
  // Null config means reuse is off or Git reads config and attributes the host cannot stamp (WSL).
  const config = stampPaths ? await configRead : null
  if (!stampPaths || !config) {
    return runNumstat(worktreePath, cached, detectRenames, entries, options)
  }
  const stamp = await readWorktreePathsDiffStamp(worktreePath, stampPaths, options, [
    ...config.files,
    ...config.attributeFiles
  ])
  const readKey = JSON.stringify([worktreePath, cached, detectRenames])
  const reused = settledNumstatCache.get(readKey, stamp)
  if (reused) {
    return { stats: reused, complete: true }
  }
  const pass = await runNumstat(worktreePath, cached, detectRenames, entries, options)
  if (pass?.complete) {
    settledNumstatCache.set(readKey, stamp, pass.stats, readGeneration)
  }
  return pass
}

/** Returns false when a numstat pass failed or excluded paths, so callers skip caching it. */
export async function attachLineStats(
  worktreePath: string,
  entries: GitStatusEntry[],
  options: GitRuntimeOptions = {}
): Promise<boolean> {
  if (entries.length === 0) {
    return true
  }
  const { hasStaged, hasUnstaged, hasStagedRenames, hasUnstagedRenames, untrackedPaths } =
    collectGitStatusLineStatInputs(entries)
  const emptyStats = new Map<string, GitLineStats>()
  const skippedPass: NumstatPass = { stats: emptyStats, complete: true }
  // One config read serves both passes.
  const configRead =
    (hasStaged || hasUnstaged) && isNumstatReuseEnabled()
      ? readStampedGitConfig(worktreePath, options)
      : Promise.resolve(null)
  // Approximates status's rename policy: -M only for areas where status reported a rename.
  const [stagedPass, unstagedPass, untrackedStats] = await Promise.all([
    hasStaged
      ? readNumstatThroughSettledCache(
          worktreePath,
          true,
          hasStagedRenames,
          entries,
          configRead,
          options
        )
      : Promise.resolve(skippedPass),
    hasUnstaged
      ? readNumstatThroughSettledCache(
          worktreePath,
          false,
          hasUnstagedRenames,
          entries,
          configRead,
          options
        )
      : Promise.resolve(skippedPass),
    // Node reads need host paths even when Git runs in WSL.
    collectUntrackedAdditions(
      resolveWorktreeFilesystemPath(worktreePath, options),
      untrackedPaths,
      options.signal
    )
  ])
  for (const entry of entries) {
    const area = entry.area
    applyLineStats(
      entry,
      area === 'staged'
        ? (stagedPass?.stats ?? emptyStats).get(entry.path)
        : area === 'unstaged'
          ? (unstagedPass?.stats ?? emptyStats).get(entry.path)
          : untrackedStats.get(entry.path)
    )
  }
  return stagedPass?.complete === true && unstagedPass?.complete === true
}
