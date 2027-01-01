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
import type { GitExecOptions } from '../../command-runner/git-exec-options'
import { invalidateGitReadCaches } from '../git-read-cache-invalidation'
import { bulkPathspecCommands, gitReportedPath, literalPathspec } from '../git-pathspec'
import type {
  BulkDiscardResult,
  RefusedDiscard
} from '../../../../shared/source-control/listing/source-control-discard-all-sequence'
import { encodeGitPathspecs } from '../../../../shared/git/paths/git-pathspec-stdin'
import { redoWriteForDriveCheckoutSuspects } from '../drive-checkout/drive-checkout-suspect-writes'
import {
  listIntentToAddPaths,
  listTrackedIndexEntries,
  removeIntentToAddEntries
} from './intent-to-add-discard'
import { findNestedWorktreeRefusals } from './nested-worktree-discard-guard'
import { guardTrackedRestore } from './tracked-restore-guard'

const DISCARD_WRITE = ['restore', '--worktree'] as const

export async function discardChanges(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions = {},
  otherProjects?: readonly string[]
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
        trackedEntries.paths,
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

    const [refusal] = await findNestedWorktreeRefusals(
      worktreePath,
      [filePath],
      options,
      otherProjects
    )
    if (refusal) {
      throw new Error(refusal.reason)
    }
    await removeSafeUntrackedDiscardTarget(worktreePath, filePath, async (targetPath) => {
      if (intentToAdd) {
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
    })
  } finally {
    invalidateGitReadCaches()
  }
}

type FindChangedPaths = (paths: readonly string[]) => Promise<readonly string[]>

type DiscardBatchGuard = {
  findChangedPaths: FindChangedPaths
  refused: RefusedDiscard[]
}

async function executeDiscardBatch(
  args: string[],
  options: GitExecOptions,
  paths: readonly string[],
  guard?: DiscardBatchGuard
): Promise<void> {
  if (!guard) {
    await gitExecFileAsync(args, options)
    return
  }

  // Refuse the whole invocation if a save lands while Git waits for admission.
  const changed = new Error('A file changed on disk during staged discard.')
  try {
    await gitExecFileAsync(args, {
      ...options,
      beforeStart: async () => {
        if ((await options.beforeStart?.()) === false) {
          return false
        }
        if ((await guard.findChangedPaths(paths)).length > 0) {
          throw changed
        }
        return true
      }
    })
  } catch (error) {
    if (error !== changed) {
      throw error
    }
    for (const path of paths) {
      guard.refused.push({ path, reason: changed.message })
    }
  }
}

async function cleanUntrackedPaths(
  worktreePath: string,
  filePaths: readonly string[],
  options: GitRuntimeOptions = {},
  guard?: DiscardBatchGuard
): Promise<void> {
  // Git pathspecs avoid recursive deletion through symlinked parents; empty chunks must never invoke clean.
  // A file row can become a folder at any time before Git runs, so exclude its descendants in Git itself.
  const leadingArgs = ['clean', '-ffdx', '--']
  const pathBySpec = new Map<string, string>()
  const commands = bulkPathspecCommands(
    leadingArgs,
    filePaths,
    worktreePath,
    options,
    (filePath) => {
      const spec = literalPathspec(filePath, worktreePath, options)
      if (guard) {
        pathBySpec.set(spec, filePath)
      }
      return filePath.endsWith('/')
        ? spec
        : [spec, `:(exclude,literal)${gitReportedPath(filePath, worktreePath, options)}/`]
    }
  )
  for (const args of commands) {
    const paths = args.slice(leadingArgs.length).flatMap((spec) => pathBySpec.get(spec) ?? [])
    await executeDiscardBatch(args, gitOptionsForWorktree(worktreePath, options), paths, guard)
  }
}

/** Discard every path except folders holding a worktree of this repository or another Orca project, which are reported as refused. */
export async function bulkDiscardChanges(
  worktreePath: string,
  filePaths: string[],
  options: GitRuntimeOptions & { findChangedPaths?: FindChangedPaths } = {},
  otherProjects?: readonly string[]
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
      options,
      otherProjects
    )
    const batchGuard = options.findChangedPaths
      ? { findChangedPaths: options.findChangedPaths, refused }
      : undefined
    const refusedPaths = new Set(refused.map(({ path: refusedPath }) => refusedPath))
    const untrackedPaths = requestedUntracked.filter((filePath) => !refusedPaths.has(filePath))
    const intentToAddList = [...intentToAddPaths].filter((filePath) => !refusedPaths.has(filePath))
    const intentToAddGitPaths = new Set(
      intentToAddList.map((filePath) => gitReportedPath(filePath, worktreePath, options))
    )
    const beforeStart = guardTrackedRestore(
      worktreePath,
      trackedEntries.paths.filter((file) => !intentToAddGitPaths.has(file)),
      trackedEntries.nonGitlinkPaths,
      { requestedPaths: filePaths, untrackedPaths },
      options
    )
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
                options
              )
            : []
        const pathsToClean = [...untrackedPaths, ...removedIntentToAddPaths]
        if (pathsToClean.length > 0) {
          await cleanUntrackedPaths(worktreePath, pathsToClean, options, batchGuard)
        }
      },
      async () => {
        if (restorePaths.length === 0) {
          return
        }
        // Use full stat checks once; a second restore could overwrite a save after the first.
        const restore = batchGuard
          ? ['-c', 'core.checkStat=default', ...DISCARD_WRITE]
          : DISCARD_WRITE
        // Restore can clear an untracked path that blocks a tracked one.
        const restoreGuard = batchGuard && {
          ...batchGuard,
          findChangedPaths: () => batchGuard.findChangedPaths(filePaths)
        }
        await executeDiscardBatch(
          [...restore, '--pathspec-from-file=-', '--pathspec-file-nul'],
          {
            ...gitOptionsForWorktree(worktreePath, options),
            beforeStart,
            stdin: encodeGitPathspecs(
              restorePaths.map((filePath) => literalPathspec(filePath, worktreePath, options))
            )
          },
          restorePaths,
          restoreGuard
        )
        if (!batchGuard) {
          await redoWriteForDriveCheckoutSuspects(
            worktreePath,
            restorePaths,
            DISCARD_WRITE,
            options
          )
        }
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

function isWithinWorktree(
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
