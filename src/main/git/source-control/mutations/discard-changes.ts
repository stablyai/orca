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
import type { BulkDiscardResult } from '../../../../shared/source-control/listing/source-control-discard-all-sequence'
import { encodeGitPathspecs } from '../../../../shared/git/paths/git-pathspec-stdin'
import { redoWriteForDriveCheckoutSuspects } from '../drive-checkout/drive-checkout-suspect-writes'
import {
  listIntentToAddPaths,
  listTrackedIndexEntries,
  removeIntentToAddEntries
} from './intent-to-add-discard'
import { findNestedWorktreeRefusals } from './nested-worktree-discard-guard'
import { guardTrackedRestore } from './tracked-restore-guard'
import { readUnstagedRenameSources, restoreMissingPaths } from './unstaged-rename-source'

const DISCARD_WRITE = ['restore', '--worktree'] as const

export async function discardChanges(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions = {}
): Promise<void> {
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

    const [refusal] = await findNestedWorktreeRefusals(worktreePath, [filePath], options)
    if (refusal) {
      throw new Error(refusal.reason)
    }
    await removeSafeUntrackedDiscardTarget(worktreePath, filePath, async (targetPath) => {
      let renameSource: string | undefined
      if (intentToAdd) {
        const sources = await readUnstagedRenameSources(worktreePath, options)
        renameSource = sources.get(gitReportedPath(targetPath, worktreePath, options))
        const removedPaths = await removeIntentToAddEntries(
          worktreePath,
          [targetPath],
          trackedEntries.emptyBlobModes,
          options
        )
        if (removedPaths.length === 0) {
          return
        }
      }
      await cleanUntrackedPaths(worktreePath, [targetPath], options)
      await restoreMissingPaths(worktreePath, renameSource ? [renameSource] : [], options)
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

/** Discard every path except folders holding a worktree of this repository, which are reported as refused. */
export async function bulkDiscardChanges(
  worktreePath: string,
  filePaths: string[],
  options: GitRuntimeOptions = {}
): Promise<BulkDiscardResult> {
  invalidateGitReadCaches()
  if (filePaths.length === 0) {
    return { refused: [] }
  }

  try {
    assertPathsWithinWorktree(worktreePath, filePaths)

    const trackedEntries = await listTrackedIndexEntries(worktreePath, filePaths, options)
    const { trackedPaths, untrackedPaths: requestedUntracked } = partitionTrackedPathSpecs(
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
    const restorePaths = trackedPaths.filter((filePath) => !intentToAddPaths.has(filePath))
    const refused = await findNestedWorktreeRefusals(
      worktreePath,
      [...requestedUntracked, ...intentToAddPaths],
      options
    )
    const refusedPaths = new Set(refused.map(({ path: refusedPath }) => refusedPath))
    const untrackedPaths = requestedUntracked.filter((filePath) => !refusedPaths.has(filePath))
    const intentToAddList = [...intentToAddPaths].filter((filePath) => !refusedPaths.has(filePath))
    const intentToAddGitPaths = new Set(
      intentToAddList.map((filePath) => gitReportedPath(filePath, worktreePath, options))
    )
    const beforeStart = guardTrackedRestore(
      worktreePath,
      [...trackedEntries.nonGitlinkPaths].filter((file) => !intentToAddGitPaths.has(file)),
      { requestedPaths: filePaths, untrackedPaths },
      options
    )
    await removeSafeUntrackedDiscardTargets(
      worktreePath,
      [...untrackedPaths, ...intentToAddList],
      async () => {
        const renameSources =
          intentToAddList.length > 0
            ? await readUnstagedRenameSources(worktreePath, options)
            : undefined
        const removedIntentToAddPaths =
          intentToAddList.length > 0
            ? await removeIntentToAddEntries(
                worktreePath,
                intentToAddList,
                trackedEntries.emptyBlobModes,
                options
              )
            : []
        const pathsToClean = [...untrackedPaths, ...removedIntentToAddPaths]
        if (pathsToClean.length > 0) {
          await cleanUntrackedPaths(worktreePath, pathsToClean, options)
        }
        await restoreMissingPaths(
          worktreePath,
          removedIntentToAddPaths.flatMap(
            (filePath) => renameSources?.get(gitReportedPath(filePath, worktreePath, options)) ?? []
          ),
          options
        )
      },
      async () => {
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
    return { refused }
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
