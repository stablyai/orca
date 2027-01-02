import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { readGitCommandFailureStderr } from '#shared/git/commands/git-command-failure-text'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import { collectGitStatusLineStatInputs } from '#shared/git/status/git-status-line-stat-inputs'
import {
  applyLineStats,
  collectUntrackedAdditions,
  parseNumstat,
  type GitLineStats
} from '#shared/git/status/git-uncommitted-line-stats'

import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { resolveWorktreeFilesystemPath } from '../worktree-filesystem-path'
import { literalPathspec } from '../git-pathspec'
import { settledNumstatCache } from '../git-read-cache-invalidation'
import { readStampedGitConfig, type StampedGitConfig } from '../input-stamps/stamped-git-config'
import { addGitattributesStampPaths } from '../input-stamps/gitattributes-stamp-paths'
import { readWorktreePathsDiffStamp } from '../input-stamps/worktree-diff-stamp'

type NumstatPass = { stats: Map<string, GitLineStats>; complete: boolean }

// Git stops at the first unreadable working file. Never turn a failing status poll into one diff per file.
const MAX_UNREADABLE_RETRIES = 2

async function runNumstat(
  worktreePath: string,
  cached: boolean,
  detectRenames: boolean,
  entries: readonly GitStatusEntry[],
  options: GitRuntimeOptions,
  workingPath?: string
): Promise<NumstatPass> {
  const args = [
    '-c',
    'core.quotePath=false',
    '-c',
    'diff.autoRefreshIndex=false',
    'diff',
    '-z',
    ...(cached ? ['--cached', '--ignore-submodules=dirty'] : []),
    '--numstat',
    detectRenames ? '-M' : '--no-renames'
  ]
  let target =
    workingPath &&
    !detectRenames &&
    workingPath.length <= 4096 &&
    !workingPath.includes('\uFFFD') &&
    !workingPath.startsWith('../')
      ? workingPath
      : undefined
  const excluded = new Set<string>()
  for (;;) {
    try {
      const { stdout } = await gitExecFileAsync(
        target ? [...args, '--', literalPathspec(target, worktreePath, options)] : args,
        gitReadOptionsForWorktree(worktreePath, options)
      )
      const stats = parseNumstat(stdout)
      // A nested .git marker may still route to a parent checkout.
      if (target && !stats.has(target)) {
        target = undefined
        continue
      }
      return { stats, complete: excluded.size === 0 }
    } catch (error) {
      if (options.signal?.aborted) {
        throw error
      }
      if (cached || excluded.size >= MAX_UNREADABLE_RETRIES) {
        break
      }
      const stderr = readGitCommandFailureStderr(error) ?? ''
      if (
        target &&
        (errnoCodeOrUnknown(error) === 'E2BIG' ||
          /^fatal: (?:pathspec |.* is beyond a symbolic link)/im.test(stderr))
      ) {
        target = undefined
        continue
      }
      const path = /(?:^|\n)fatal: cannot hash ([^\r\n]+)\r?\n?$/.exec(stderr)?.[1]
      const entry = entries.find((row) => row.area === 'unstaged' && row.path === path)
      if (!entry || excluded.has(entry.path)) {
        break
      }
      if (excluded.size === 0) {
        args.push('--')
      }
      excluded.add(entry.path)
      if (!entries.some((row) => row.area === 'unstaged' && !excluded.has(row.path))) {
        break
      }
      args.push(`:(top,exclude,literal)${entry.path}`)
      // A staged rename also supplies oldPath on an unstaged modification. Its old name may be reused.
      if (entry.status === 'renamed' && entry.oldPath) {
        args.push(`:(top,exclude,literal)${entry.oldPath}`)
      }
    }
  }
  return { stats: new Map(), complete: false }
}

// Statting more files than this costs about as much as the numstat it would skip.
const MAX_STAMPED_PATHS = 512

/** Rollback switch: `ORCA_GIT_STATUS_NUMSTAT_REUSE=0` recomputes every numstat pass. */
function isNumstatReuseEnabled(): boolean {
  return process.env.ORCA_GIT_STATUS_NUMSTAT_REUSE !== '0'
}

/** Unstaged working files (unlisted ones would be status rows) plus every `.gitattributes` that applies; null if unstampable. */
function numstatStampPaths(
  entries: readonly GitStatusEntry[],
  cached: boolean
): { stampPaths: string[]; workingPath: string | undefined } | null {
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
  return {
    stampPaths: [...workingPaths, ...attributePaths],
    // Extra pathspecs can cost more than a full scan in sparse or fsmonitor-enabled checkouts.
    workingPath: workingPaths.length === 1 ? workingPaths[0] : undefined
  }
}

/** Reuse a numstat pass while HEAD, index, config, attributes and stamped working files are provably unchanged. */
async function readNumstatThroughSettledCache(
  worktreePath: string,
  cached: boolean,
  detectRenames: boolean,
  entries: readonly GitStatusEntry[],
  configRead: Promise<StampedGitConfig | null>,
  options: GitRuntimeOptions
): Promise<NumstatPass> {
  const readGeneration = settledNumstatCache.beginRead()
  const paths = numstatStampPaths(entries, cached)
  // Null config means reuse is off or Git reads config and attributes the host cannot stamp (WSL).
  const config = paths ? await configRead : null
  if (!paths || !config) {
    return runNumstat(worktreePath, cached, detectRenames, entries, options)
  }
  const stamp = await readWorktreePathsDiffStamp(worktreePath, paths.stampPaths, options, [
    ...config.files,
    ...config.attributeFiles
  ])
  const readKey = JSON.stringify([worktreePath, cached, detectRenames])
  const reused = settledNumstatCache.get(readKey, stamp)
  if (reused) {
    return { stats: reused, complete: true }
  }
  const pass = await runNumstat(
    worktreePath,
    cached,
    detectRenames,
    entries,
    options,
    stamp ? paths.workingPath : undefined
  )
  if (pass.complete) {
    settledNumstatCache.set(readKey, stamp, pass.stats, readGeneration)
  }
  return pass
}

/** Returns false when a numstat pass failed, so callers skip caching it. */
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
  const emptyStats: NumstatPass = { stats: new Map(), complete: true }
  // One config read serves both passes.
  const configRead =
    (hasStaged || hasUnstaged) && isNumstatReuseEnabled()
      ? readStampedGitConfig(worktreePath, options)
      : Promise.resolve(null)
  // A pass that needs no config leaves a cancelled read unawaited.
  void configRead.catch(() => {})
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
      : Promise.resolve(emptyStats),
    hasUnstaged
      ? readNumstatThroughSettledCache(
          worktreePath,
          false,
          hasUnstagedRenames,
          entries,
          configRead,
          options
        )
      : Promise.resolve(emptyStats),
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
        ? stagedPass.stats.get(entry.path)
        : area === 'unstaged'
          ? unstagedPass.stats.get(entry.path)
          : untrackedStats.get(entry.path)
    )
  }
  return stagedPass.complete && unstagedPass.complete
}
