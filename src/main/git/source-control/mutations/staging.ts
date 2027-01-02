import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { invalidateGitReadCaches } from '../git-read-cache-invalidation'
import { bulkPathspecCommands, gitReportedPath, literalPathspec } from '../git-pathspec'
import { withoutVanishedPaths } from './vanished-stage-paths'
import { gitExecIndexWrite } from './sparse-checkout-index-write'
import {
  findPathsBehindLinkedFolders,
  isBeyondSymlinkRefusal,
  pathsBehindLinkedFolders,
  stageDeletionsBehindLinks
} from './linked-folder-stage-paths'
import { encodeGitPathspecs } from '#shared/git/paths/git-pathspec-stdin'
import {
  getConflictResolutions,
  type ConflictResolution
} from '#shared/source-control/listing/source-control-entry-actions'
import { parseUnmergedEntry } from '#shared/git/status/git-status-conflict-entries'
import {
  isPartialStageFailure,
  stageGitWorktreeScope,
  type GitStageWorktreeScope,
  type GitStageWorktreeScopeReceipt
} from '#shared/git/paths/git-stage-worktree-scope'
import { findExistingWorktreeSymlinkPaths } from '../../worktrees/content-paths/worktree-symlink-detection'
import { checkIgnoredPaths } from '../ignores/check-ignored-paths'
import { withoutPathsInsideSubmodules } from '../submodules/submodule-paths'
import { findLeftoverConflictMarkers } from './leftover-conflict-markers'
import { redoWriteForDriveCheckoutSuspects } from '../drive-checkout/drive-checkout-suspect-writes'
import { runWithGitWorktreeOperationLock } from '#shared/git/worktrees/git-worktree-operation-lock'
import { trackGitOperationWriters } from '../../command-runner/git-writer-lifetime'

const STAGE_WRITE = ['add', '--update'] as const

// Plain add stages a tracked file inside an ignored folder but exits 1; --update does not.
async function partitionTrackedStagePaths(
  worktreePath: string,
  filePaths: readonly string[],
  options: GitRuntimeOptions
): Promise<{ trackedPaths: string[]; untrackedPaths: string[] }> {
  const commands = bulkPathspecCommands(['ls-files', '-z', '--'], filePaths, worktreePath, options)
  // Past one argv chunk, one diff lists every tracked path that has something to stage.
  const { stdout } = await gitExecFileAsync(
    commands.length === 1
      ? commands[0]
      : ['diff-files', '--ignore-submodules=dirty', '--name-only', '--relative', '-z'],
    // An output cap would block staging in a worktree with very many changed files.
    { ...gitOptionsForWorktree(worktreePath, options), maxBuffer: Number.MAX_SAFE_INTEGER }
  )
  const indexPaths = new Set(stdout.split('\0'))
  // Exact entries only: a new file that replaced a tracked folder must still stage as untracked.
  const isTracked = (filePath: string) =>
    indexPaths.has(gitReportedPath(filePath, worktreePath, options))
  return {
    trackedPaths: filePaths.filter(isTracked),
    untrackedPaths: filePaths.filter((filePath) => !isTracked(filePath))
  }
}

export async function stageFile(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions = {}
): Promise<void> {
  invalidateGitReadCaches()
  try {
    const { trackedPaths } = await partitionTrackedStagePaths(worktreePath, [filePath], options)
    try {
      await gitExecIndexWrite(
        [
          'add',
          ...(trackedPaths.length > 0 ? ['--update'] : []),
          '--',
          literalPathspec(filePath, worktreePath, options)
        ],
        gitOptionsForWorktree(worktreePath, options)
      )
    } catch (error) {
      if (!isBeyondSymlinkRefusal(error)) {
        throw error
      }
      const behindLinks = await pathsBehindLinkedFolders(worktreePath, [filePath], error, options)
      await stageDeletionsBehindLinks(worktreePath, behindLinks, options)
      return
    }
    await redoWriteForDriveCheckoutSuspects(worktreePath, [filePath], STAGE_WRITE, options)
  } finally {
    invalidateGitReadCaches()
  }
}

/** Git's own resolution: add keeps the worktree file; rm records the deletion and removes any leftover copy. */
export function resolveConflict(
  worktreePath: string,
  filePath: string,
  resolution: ConflictResolution,
  options: GitRuntimeOptions = {}
): Promise<void> {
  const lifetime = trackGitOperationWriters(options)
  const executionOptions = lifetime.options
  // Two clients resolving one path must each re-check after the other's change lands.
  return runWithGitWorktreeOperationLock(
    worktreePath,
    undefined,
    async () => {
      const pathspec = literalPathspec(filePath, worktreePath, options)
      // Re-read the path: a stale row (phone poll, another client) must not override what is there now.
      const { stdout } = await gitExecFileAsync(
        ['status', '--porcelain=v2', '-z', '--untracked-files=no', '--', pathspec],
        gitOptionsForWorktree(worktreePath, executionOptions)
      )
      // Exact path only: a directory pathspec would match its conflicts and then stage the whole directory.
      const reportedPath = gitReportedPath(filePath, worktreePath, options)
      const record = stdout
        .split('\0')
        .find(
          (line) => line.startsWith('u ') && line.split(' ').slice(10).join(' ') === reportedPath
        )
      const entry = record ? await parseUnmergedEntry(worktreePath, record) : null
      if (!record || !entry) {
        throw new Error(`${filePath} is no longer in conflict. Refresh to see its current state.`)
      }
      // The UI's own rule on the live conflict: a file missing from disk only offers keep_deletion.
      if (!getConflictResolutions(entry).includes(resolution)) {
        throw new Error(
          `${filePath} has changed since this list loaded. Refresh to see its current state.`
        )
      }
      if (resolution === 'mark_resolved') {
        const lines = await findLeftoverConflictMarkers(
          worktreePath,
          pathspec,
          record,
          executionOptions
        )
        if (lines.length > 0) {
          const listed = lines.slice(0, 4).join(', ') + (lines.length > 4 ? ', …' : '')
          throw new Error(
            `${filePath} still has conflict markers (${lines.length > 1 ? 'lines' : 'line'} ${listed}). Remove them, or stage the file from a terminal if they belong in it.`
          )
        }
      }
      if (resolution !== 'keep_deletion') {
        await stageFile(worktreePath, filePath, executionOptions)
        return
      }
      // Plain rm deletes through a linked folder. Git reports no file behind a symlink, but follows a junction.
      // A submodule's folder can hold work that no other place has, so only its entry goes.
      const [, , submodule, , , , worktreeMode] = record.split(' ')
      const keepWorktree =
        worktreeMode === '000000' ||
        submodule.startsWith('S') ||
        (await findPathsBehindLinkedFolders(worktreePath, [filePath], executionOptions)).size > 0
      invalidateGitReadCaches()
      try {
        await gitExecIndexWrite(
          ['rm', '--force', '--quiet', ...(keepWorktree ? ['--cached'] : []), '--', pathspec],
          gitOptionsForWorktree(worktreePath, executionOptions)
        )
      } finally {
        invalidateGitReadCaches()
      }
    },
    lifetime.waitForWriters
  )
}

export async function unstageFile(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions = {}
): Promise<void> {
  invalidateGitReadCaches()
  try {
    // Reset treats an unborn HEAD as an empty tree, preserving the working file.
    await gitExecFileAsync(
      ['reset', '--quiet', '--', literalPathspec(filePath, worktreePath, options)],
      {
        ...gitOptionsForWorktree(worktreePath, options)
      }
    )
  } finally {
    invalidateGitReadCaches()
  }
}

// Use stdin to avoid argv limits and repeated index writes.
export async function bulkStageFiles(
  worktreePath: string,
  filePaths: string[],
  options: GitRuntimeOptions = {}
): Promise<void> {
  invalidateGitReadCaches()
  if (filePaths.length === 0) {
    return
  }
  try {
    const { trackedPaths, untrackedPaths } = await partitionTrackedStagePaths(
      worktreePath,
      filePaths,
      options
    )
    let behindLinks = new Set<string>()
    let partialFailure: unknown
    for (const [flags, paths] of [
      [['--update'], trackedPaths],
      [[], untrackedPaths]
    ]) {
      let remaining = paths
      while (remaining.length > 0) {
        try {
          await gitExecIndexWrite(
            ['add', '--ignore-errors', ...flags, '--pathspec-from-file=-', '--pathspec-file-nul'],
            {
              ...gitOptionsForWorktree(worktreePath, options),
              stdin: encodeGitPathspecs(
                remaining.map((filePath) => literalPathspec(filePath, worktreePath, options))
              )
            }
          )
          break
        } catch (error) {
          if (isPartialStageFailure(error)) {
            partialFailure = error
            break
          }
          if (isBeyondSymlinkRefusal(error)) {
            const behind = await pathsBehindLinkedFolders(worktreePath, remaining, error, options)
            behindLinks = behindLinks.union(behind)
            remaining = remaining.filter((filePath) => !behind.has(filePath))
            continue
          }
          // One path deleted since the listing makes Git stage nothing; each retry has fewer paths.
          remaining = await withoutVanishedPaths(worktreePath, remaining, error, options)
        }
      }
      // Per group: a refused untracked add must not skip the redo of what is already staged.
      await redoWriteForDriveCheckoutSuspects(worktreePath, remaining, STAGE_WRITE, options)
    }
    if (behindLinks.size > 0) {
      await stageDeletionsBehindLinks(worktreePath, behindLinks, options)
    }
    if (partialFailure !== undefined) {
      throw partialFailure
    }
  } finally {
    invalidateGitReadCaches()
  }
}

// A capped status listing cannot enumerate every change for Stage All.
export async function stageWorktreeChanges(
  worktreePath: string,
  scope: GitStageWorktreeScope,
  options: GitRuntimeOptions & { sharedLinkPaths?: readonly string[] } = {}
): Promise<GitStageWorktreeScopeReceipt> {
  invalidateGitReadCaches()
  try {
    const gitOptions = gitOptionsForWorktree(worktreePath, options)
    // Exclude unignored shared links from add --all; excluding an ignored path makes add exit 1.
    // A link inside a submodule is the submodule's to stage, and Git rejects it as a pathspec here.
    const sharedLinks =
      scope === 'all' && options.sharedLinkPaths && options.sharedLinkPaths.length > 0
        ? await withoutPathsInsideSubmodules(
            worktreePath,
            await findExistingWorktreeSymlinkPaths(worktreePath, options.sharedLinkPaths, {
              wslDistro: options.wslDistro
            }),
            options
          )
        : []
    const ignoredLinks = new Set(await checkIgnoredPaths(worktreePath, sharedLinks, options))
    const excludedUntrackedPaths = sharedLinks.filter((link) => !ignoredLinks.has(link))
    const redoDriveCheckoutWrites = (): Promise<void> =>
      redoWriteForDriveCheckoutSuspects(worktreePath, ['.'], STAGE_WRITE, options)
    const receipt = await stageGitWorktreeScope(
      scope,
      (args, stdin) =>
        gitExecIndexWrite(args, stdin === undefined ? gitOptions : { ...gitOptions, stdin }),
      { excludedUntrackedPaths }
    ).catch(async (error: unknown) => {
      if (isPartialStageFailure(error)) {
        await redoDriveCheckoutWrites()
      }
      throw error
    })
    await redoDriveCheckoutWrites()
    return receipt
  } finally {
    invalidateGitReadCaches()
  }
}

// Use stdin to avoid argv limits and repeated index writes.
export async function bulkUnstageFiles(
  worktreePath: string,
  filePaths: string[],
  options: GitRuntimeOptions = {}
): Promise<void> {
  invalidateGitReadCaches()
  if (filePaths.length === 0) {
    return
  }
  try {
    await gitExecFileAsync(['reset', '--quiet', '--pathspec-from-file=-', '--pathspec-file-nul'], {
      ...gitOptionsForWorktree(worktreePath, options),
      stdin: encodeGitPathspecs(
        filePaths.map((filePath) => literalPathspec(filePath, worktreePath, options))
      )
    })
  } finally {
    invalidateGitReadCaches()
  }
}
