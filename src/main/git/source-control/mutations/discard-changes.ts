import {
  type GitWorktreeChange,
  type GitUnstagedRename,
  worktreeChangePath
} from '../../../../shared/git/paths/git-worktree-change'
import * as path from 'node:path'
import {
  removeSafeUntrackedDiscardTarget,
  removeSafeUntrackedDiscardTargets
} from '../../../../shared/git/paths/git-discard-path-safety'
import { partitionTrackedPathSpecs } from '../../../../shared/git/paths/git-tracked-pathspecs'

import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { invalidateGitReadCaches } from '../git-read-cache-invalidation'
import { bulkPathspecCommands, gitReportedPath, literalPathspec } from '../git-pathspec'
import { encodeGitPathspecs } from '../../../../shared/git/paths/git-pathspec-stdin'
import { redoWriteForDriveCheckoutSuspects } from '../drive-checkout/drive-checkout-suspect-writes'
import {
  listTrackedIndexEntries,
  prepareIntentToAddDiscard,
  removeIntentToAddEntries
} from './intent-to-add-discard'
import { listIntentToAddPaths } from './selected-index-entries'
import { guardTrackedRestore } from './tracked-restore-guard'

const DISCARD_WRITE = ['restore', '--worktree'] as const

export async function discardChanges(
  worktreePath: string,
  filePath: GitWorktreeChange,
  options: GitRuntimeOptions = {}
): Promise<void> {
  if (typeof filePath !== 'string') {
    return bulkDiscardChanges(worktreePath, [filePath], options)
  }
  invalidateGitReadCaches()
  try {
    assertPathsWithinWorktree(worktreePath, [filePath])

    const trackedEntries = await listTrackedIndexEntries(worktreePath, [filePath], options)
    const tracked = trackedEntries.paths.length > 0
    const emptyIndexEntry = trackedEntries.emptyBlobModes.has(
      gitReportedPath(filePath, worktreePath, options)
    )
    const intentToAdd =
      emptyIndexEntry && (await listIntentToAddPaths(worktreePath, [filePath], options)).size > 0
    if (tracked && !intentToAdd) {
      const beforeStart = guardTrackedRestore(
        worktreePath,
        trackedEntries.nonGitlinkPaths,
        { requestedPaths: [filePath], untrackedPaths: [] },
        options
      )
      await gitExecFileAsync(
        ['restore', '--worktree', '--', literalPathspec(filePath, worktreePath, options)],
        {
          ...gitOptionsForWorktree(worktreePath, options),
          beforeStart
        }
      )
      await redoWriteForDriveCheckoutSuspects(worktreePath, [filePath], DISCARD_WRITE, options)
      return
    }

    await removeSafeUntrackedDiscardTarget(worktreePath, filePath, async (targetPath) => {
      if (intentToAdd) {
        const removedPaths = await removeIntentToAddEntries(
          worktreePath,
          [targetPath],
          trackedEntries.emptyBlobModes,
          options,
          await prepareIntentToAddDiscard(worktreePath, [targetPath], options)
        )
        if (removedPaths.length === 0) {
          return
        }
      }
      await cleanUntrackedPaths(worktreePath, [targetPath], options)
    })
  } finally {
    invalidateGitReadCaches()
  }
}

async function cleanUntrackedPaths(
  worktreePath: string,
  filePaths: readonly string[],
  options: GitRuntimeOptions = {}
): Promise<void> {
  // Git pathspecs avoid recursive deletion through symlinked parents; empty chunks must never invoke clean.
  const commands = bulkPathspecCommands(['clean', '-ffdx', '--'], filePaths, worktreePath, options)
  for (const args of commands) {
    await gitExecFileAsync(args, { ...gitOptionsForWorktree(worktreePath, options) })
  }
}

export async function bulkDiscardChanges(
  worktreePath: string,
  targets: GitWorktreeChange[],
  options: GitRuntimeOptions = {}
): Promise<void> {
  invalidateGitReadCaches()
  if (targets.length === 0) {
    return
  }

  try {
    const filePaths = targets.map(worktreeChangePath)
    const renames = targets.filter(
      (target): target is GitUnstagedRename => typeof target !== 'string'
    )
    assertPathsWithinWorktree(worktreePath, filePaths)
    assertPathsWithinWorktree(
      worktreePath,
      renames.map(({ oldPath }) => oldPath)
    )

    const trackedEntries = await listTrackedIndexEntries(worktreePath, filePaths, options)
    const { trackedPaths, untrackedPaths } = partitionTrackedPathSpecs(
      filePaths,
      trackedEntries.paths,
      (filePath) => gitReportedPath(filePath, worktreePath, options)
    )
    const intentToAddCandidates = trackedPaths.filter((filePath) =>
      trackedEntries.emptyBlobModes.has(gitReportedPath(filePath, worktreePath, options))
    )
    const intentToAddPaths =
      intentToAddCandidates.length > 0
        ? await listIntentToAddPaths(worktreePath, intentToAddCandidates, options)
        : new Set<string>()
    if (renames.some(({ path }) => !intentToAddPaths.has(path))) {
      throw new Error('The rename changed. Refresh Source Control before discarding.')
    }
    const restorePaths = trackedPaths.filter((filePath) => !intentToAddPaths.has(filePath))
    const intentToAddList = [...intentToAddPaths]
    const intentToAddGitPaths = new Set(
      intentToAddList.map((filePath) => gitReportedPath(filePath, worktreePath, options))
    )
    const beforeStart = guardTrackedRestore(
      worktreePath,
      [...trackedEntries.nonGitlinkPaths].filter((file) => !intentToAddGitPaths.has(file)),
      { requestedPaths: filePaths, untrackedPaths },
      options
    )
    let repoPrefix = ''
    await removeSafeUntrackedDiscardTargets(
      worktreePath,
      [...untrackedPaths, ...intentToAddList],
      async () => {
        const removedIntentToAddPaths =
          intentToAddList.length > 0
            ? await removeIntentToAddEntries(
                worktreePath,
                intentToAddList,
                trackedEntries.emptyBlobModes,
                options,
                repoPrefix
              )
            : []
        const pathsToClean = [...untrackedPaths, ...removedIntentToAddPaths]
        if (pathsToClean.length > 0) {
          await cleanUntrackedPaths(worktreePath, pathsToClean, options)
        }
        if (renames.length) {
          const removed = new Set(removedIntentToAddPaths)
          if (renames.some(({ path }) => !removed.has(path))) {
            throw new Error(
              'The index changed during discard. Review the remaining files in Source Control.'
            )
          }
        }
      },
      async () => {
        if (intentToAddList.length) {
          repoPrefix = await prepareIntentToAddDiscard(
            worktreePath,
            intentToAddList,
            options,
            renames
          )
        }
        if (restorePaths.length === 0) {
          return
        }
        await gitExecFileAsync(
          ['restore', '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'],
          {
            ...gitOptionsForWorktree(worktreePath, options),
            beforeStart,
            stdin: encodeGitPathspecs(
              restorePaths.map((filePath) => literalPathspec(filePath, worktreePath, options))
            )
          }
        )
        await redoWriteForDriveCheckoutSuspects(worktreePath, restorePaths, DISCARD_WRITE, options)
      }
    )
  } finally {
    invalidateGitReadCaches()
  }
}

export function assertPathsWithinWorktree(
  worktreePath: string,
  filePaths: readonly string[]
): void {
  const resolvedWorktree = path.resolve(worktreePath)
  for (const filePath of filePaths) {
    if (!isWithinWorktree(path, resolvedWorktree, path.resolve(resolvedWorktree, filePath))) {
      throw new Error(`Path "${filePath}" resolves outside the worktree`)
    }
  }
}

export function isWithinWorktree(
  pathApi: Pick<typeof path, 'isAbsolute' | 'relative' | 'sep'>,
  resolvedWorktree: string,
  resolvedTarget: string
): boolean {
  const relativeTarget = pathApi.relative(resolvedWorktree, resolvedTarget)
  return !(
    relativeTarget === '' ||
    relativeTarget === '..' ||
    relativeTarget.startsWith(`..${pathApi.sep}`) ||
    pathApi.isAbsolute(relativeTarget)
  )
}
