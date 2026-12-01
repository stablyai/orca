import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  releaseStartupRemovalFence,
  type BackgroundWorktreeRemovalJob
} from '../../../workspaces/removal/worktree-background-removal'
import {
  resolveWorktreeRemovalMetadata,
  resolveWorktreeRemovalRepoOwner
} from '../../../workspaces/removal/worktree-removal-repo-owner'
import type { RuntimePreservedBranchCleanup } from '../../repositories/runtime-preserved-branch-cleanup'
import { listWorktreesSharedStrict as listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-scan-cache'
import { usesNativeWindowsRemoval } from '../../../git/worktrees/removal/windows-worktree-removal'
import {
  deleteBranchOfUnregisteredWorktree,
  finishUnregisteredWorktreeRemoval
} from '../../../git/worktrees/removal/worktree-removal'
import { removeHostTree } from '../../../filesystem/host-tree-removal'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  findRegisteredDeletableWorktree,
  ORPHANED_WORKTREE_DIRECTORY_MESSAGE
} from '../../../workspaces/removal/worktree-removal-safety'
import {
  assertUnregisteredCheckoutGone,
  assertCheckoutNotReplaced,
  assertLeftoverIsRecordedCheckout,
  assertUnregisteredLeftoverRemovable,
  isCheckoutRegistered,
  isLeftoverStillRemovable,
  isRecordedCheckout,
  differentCheckoutAtPathError
} from '../../../workspaces/removal/worktree-removal-leftover'
import { CLIENT_REMOVAL_HOME } from '../../../workspaces/removal/worktree-removal-home-guard'
import { isCheckoutMissingGitLink } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { removeStaleLocalWorktreeRegistration } from '../../../workspaces/removal/local-worktree-removal-recovery'
import type { WorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-records'
import { persistWorktreeRemovalRecords } from '../../../workspaces/removal/worktree-removal-table'
import {
  isWorktreeTrashPath,
  renameDirectoryToWorktreeTrash
} from '../../../workspaces/removal/worktree-trash'
import {
  cleanupRemovedWorktreePushTarget,
  finishRuntimeLocalWorktreeRemoval,
  type RuntimeLocalWorktreeRemovalFinishArgs
} from './runtime-registered-local-worktree-removal'

type InterruptedWorktreeRemovalHost = {
  store: RuntimeStore
  acquireWatcherRemoval: (path: string) => Promise<{ finish: (removed: boolean) => Promise<void> }>
  closeWatchers: (path: string) => Promise<void>
  preservedBranchCleanup: Pick<RuntimePreservedBranchCleanup, 'preserveHead' | 'remember'>
  /** A retry's teardown: terminals opened in the folder before the user removed it. */
  stopPtys?: () => Promise<void>
  /** Drops the worktree's host state (metadata, history, caches), as every removal path does. */
  purge: (record: WorktreeRemovalRecord) => void | Promise<void>
  onRemoved: (record: WorktreeRemovalRecord) => void
  publish: (repoId: string) => void
}

/** The background job that finishes one interrupted removal on this host. */
export function interruptedLocalWorktreeRemovalJob(
  record: WorktreeRemovalRecord,
  host: InterruptedWorktreeRemovalHost
): BackgroundWorktreeRemovalJob {
  const resolveRemovedPushTarget = () =>
    resolveWorktreeRemovalMetadata(
      host.store,
      record.repoId,
      record.worktreeId,
      LOCAL_EXECUTION_HOST_ID
    )?.pushTarget
  return {
    run: async (stopSignal) => {
      const removedPushTarget = resolveRemovedPushTarget()
      const { result, notifyRemoved } = await finishInterruptedLocalWorktreeRemoval({
        record,
        store: host.store,
        stopSignal,
        removedPushTarget,
        acquireWatcherRemoval: (path) => {
          // Take the gate in the same tick as the loading fence so no spawn can enter between them.
          releaseStartupRemovalFence(record.worktreeId)
          return host.acquireWatcherRemoval(path)
        },
        closeWatchers: host.closeWatchers,
        stopPtys: host.stopPtys,
        preserveBranchHead: (result, fallbackHead) =>
          host.preservedBranchCleanup.preserveHead(result, fallbackHead),
        // remember() clears the cleanup target when no branch was preserved.
        finishRemoval: async (result, _rememberBranch, fallbackHead) => {
          host.preservedBranchCleanup.remember(
            record.worktreeId,
            undefined,
            result,
            fallbackHead,
            removedPushTarget
          )
          await host.purge(record)
        }
      })
      if (notifyRemoved) {
        host.onRemoved(record)
      }
      return result
    },
    publish: () => host.publish(record.repoId)
  }
}

type InterruptedLocalWorktreeRemovalArgs = Pick<
  RuntimeLocalWorktreeRemovalFinishArgs,
  'removedPushTarget' | 'closeWatchers' | 'preserveBranchHead' | 'finishRemoval'
> & {
  store: RuntimeStore
  record: WorktreeRemovalRecord
  acquireWatcherRemoval: (path: string) => Promise<{ finish: (removed: boolean) => Promise<void> }>
  stopPtys?: () => Promise<void>
  stopSignal: AbortSignal
}

/** Finish from current Git/disk evidence; delete only moved-aside trash for unregistered folders. */
async function finishInterruptedLocalWorktreeRemoval(
  args: InterruptedLocalWorktreeRemovalArgs
): Promise<{ result: RemoveWorktreeResult; notifyRemoved: boolean }> {
  const { record, store } = args
  const repo = localRemovalRepo(store, record.repoId)
  if (!repo) {
    console.warn(`[worktrees] dropping removal of ${record.worktreePath}: its repo is gone`)
    return { result: {}, notifyRemoved: true }
  }
  const localOptions = getLocalProjectWorktreeGitOptions(store, repo)
  const finishArgs: RuntimeLocalWorktreeRemovalFinishArgs = {
    store,
    removedPushTarget: args.removedPushTarget,
    closeWatchers: args.closeWatchers,
    preserveBranchHead: args.preserveBranchHead,
    finishRemoval: args.finishRemoval,
    repo,
    localOptions,
    force: record.force,
    deleteBranch: record.deleteBranch,
    target: { id: record.worktreeId }
  }
  const branch =
    record.deleteBranch && record.branch ? { name: record.branch, head: record.head } : null

  // Once moved aside to trash, retry/resume deletes ONLY trashPath and never touches worktreePath.
  if (record.trashPath) {
    if (!isWorktreeTrashPath(record.trashPath)) {
      throw new Error(`Refusing to delete non-trash worktree path: ${record.trashPath}`)
    }
    throwIfSignalAborted(args.stopSignal)
    const gate = await args.acquireWatcherRemoval(record.trashPath)
    let removed = false
    try {
      throwIfSignalAborted(args.stopSignal)
      await removeHostTree(record.trashPath, { signal: args.stopSignal })
      removed = true
    } finally {
      await gate.finish(removed)
    }
    const result = await deleteBranchOfUnregisteredWorktree(
      repo.path,
      record.worktreePath,
      branch,
      localOptions
    )
    const replacedByRegistered = await isCheckoutRegistered(record, {
      ...localOptions,
      signal: args.stopSignal
    }).catch(() => false)
    if (!replacedByRegistered) {
      await cleanupRemovedWorktreePushTarget(finishArgs)
      // Awaited like the registered branch: the removal may only be reported
      // after the purge — and the Codex pretrust deletion inside it — landed.
      await args.finishRemoval(result, true, record.head)
    }
    return { result, notifyRemoved: !replacedByRegistered }
  }

  const worktrees = await listWorktreesStrict(repo.path, {
    ...localOptions,
    signal: args.stopSignal
  })
  throwIfSignalAborted(args.stopSignal)
  const registered = worktrees.some((worktree) =>
    areWorktreePathsEqual(worktree.path, record.worktreePath)
  )
  let deletable = registered
    ? findRegisteredDeletableWorktree(
        repo.path,
        record.worktreePath,
        worktrees,
        CLIENT_REMOVAL_HOME
      )
    : undefined
  if (registered && !deletable) {
    throw new Error(
      `Worktree registration changed during deletion: ${record.worktreePath}. Retry deletion.`
    )
  }
  if (deletable && !isRecordedCheckout(deletable, record)) {
    throw differentCheckoutAtPathError(record.worktreePath)
  }
  const native = usesNativeWindowsRemoval(record.worktreePath, localOptions)
  const checkNotReplaced = () => assertCheckoutNotReplaced(record, localOptions)
  const markerOpts = { expectedMarker: record.gitdir }
  // Branch and head match a checkout moved and recreated at this path; only its marker tells them apart.
  if (deletable) {
    await checkNotReplaced()
  }
  if (
    !native &&
    deletable &&
    (await waitForPromiseWithSignal(
      isCheckoutMissingGitLink(deletable.path, localOptions),
      args.stopSignal
    ))
  ) {
    throwIfSignalAborted(args.stopSignal)
    // If Git deleted .git first, it cannot remove/validate the checkout; prune registration only and keep all files for the checks below.
    await removeStaleLocalWorktreeRegistration({
      canonicalWorktreePath: deletable.path,
      repoPath: repo.path,
      localWorktreeGitOptions: localOptions,
      registeredWorktree: deletable,
      deleteBranch: false
    })
    deletable = undefined
  }
  // Check before teardown so refused folders retain terminals/watchers.
  const leftover =
    !deletable &&
    (await assertUnregisteredLeftoverRemovable(repo.path, record.worktreePath, worktrees))
  if (leftover && !record.force) {
    throw new Error(ORPHANED_WORKTREE_DIRECTORY_MESSAGE)
  }
  if (leftover) {
    await assertLeftoverIsRecordedCheckout(record, localOptions)
  }
  throwIfSignalAborted(args.stopSignal)
  const gate = await args.acquireWatcherRemoval(record.worktreePath)
  try {
    throwIfSignalAborted(args.stopSignal)
    await args.stopPtys?.()
    throwIfSignalAborted(args.stopSignal)
    // Teardown awaited: the folder may have been swapped for another checkout since the first check.
    if (deletable) {
      await checkNotReplaced()
    }
  } catch (error) {
    await gate.finish(false)
    throw error
  }
  if (deletable) {
    const result = await finishRuntimeLocalWorktreeRemoval(
      finishArgs,
      deletable,
      gate,
      args.stopSignal,
      checkNotReplaced,
      markerOpts
    )
    return { result, notifyRemoved: true }
  }
  let result: RemoveWorktreeResult
  let removed = false
  try {
    // Teardown awaited: re-read Git so a checkout registered at or inside the folder since survives.
    if (
      leftover &&
      (await isLeftoverStillRemovable(repo.path, record, localOptions, args.stopSignal))
    ) {
      const trashPath = await renameDirectoryToWorktreeTrash(record.worktreePath)
      if (trashPath) {
        record.trashPath = trashPath
        await persistWorktreeRemovalRecords()
        await removeHostTree(trashPath, { signal: args.stopSignal })
      }
    }
    result = record.trashPath
      ? await deleteBranchOfUnregisteredWorktree(
          repo.path,
          record.worktreePath,
          branch,
          localOptions
        )
      : await finishUnregisteredWorktreeRemoval(
          repo.path,
          record.worktreePath,
          branch,
          // Recheck after teardown awaits in case a folder appeared meanwhile.
          () => assertUnregisteredCheckoutGone(record.worktreePath),
          localOptions
        )
    removed = true
  } finally {
    await gate.finish(removed)
  }
  await cleanupRemovedWorktreePushTarget(finishArgs)
  // Awaited like the registered branch: the removal may only be reported
  // after the purge — and the Codex pretrust deletion inside it — landed.
  await args.finishRemoval(result, true, record.head)
  return { result, notifyRemoved: true }
}

function localRemovalRepo(store: RuntimeStore, repoId: string) {
  const owner = resolveWorktreeRemovalRepoOwner(store, repoId, LOCAL_EXECUTION_HOST_ID)
  return owner.kind === 'resolved' ? owner.repo : undefined
}
