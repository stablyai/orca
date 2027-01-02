import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  releaseStartupRemovalFence,
  type BackgroundWorktreeRemovalJob
} from '../../../workspaces/removal/worktree-background-removal'
import {
  resolveWorktreeRemovalMetadata,
  resolveWorktreeRemovalRepoOwner
} from '../../../workspaces/removal/worktree-removal-repo-owner'
import {
  readFinderCleanupRootId,
  removeHostDirectoryHoldingOnlyDsStore
} from '../../../filesystem/host-tree-removal'
import type { InterruptedWorktreeRemovalHost } from './interrupted-worktree-removal-host'
import { listVisibleWorktreeGraphSharedStrict } from '../../../git/worktrees/catalog/worktree-scan-cache'
import type { GitWorktreeExecOptions } from '../../../git/worktrees/worktree-operation-options'
import { getWorktreeRemovalGitOptions } from '../../../workspaces/removal/worktree-removal-git-options'
import {
  assertRegisteredCheckoutUnchanged,
  findRegisteredDeletableWorktree,
  ORPHANED_WORKTREE_DIRECTORY_MESSAGE
} from '../../../workspaces/removal/worktree-removal-safety'
import {
  assertUnregisteredCheckoutMarkerAbsent,
  assertCheckoutNotReplaced,
  assertLeftoverIsRecordedCheckout,
  assertUnregisteredLeftoverRemovable,
  isLeftoverStillRemovable,
  isRecordedCheckout,
  differentCheckoutAtPathError,
  worktreeRemovalOutcome
} from '../../../workspaces/removal/worktree-removal-leftover'
import { CLIENT_REMOVAL_HOME } from '../../../workspaces/removal/worktree-removal-home-guard'
import { readCheckoutRootState } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { isPrunableGitFileWorktree } from '../../../workspaces/removal/worktree-prunable-git-file'
import type { WorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-records'
import { recordWorktreeTrashPath } from '../../../workspaces/removal/worktree-removal-table'
import {
  removeWorktreeTrashPath,
  renameDirectoryToWorktreeTrash
} from '../../../workspaces/removal/worktree-trash-rename'
import { cleanupRemovedWorktreePushTarget } from './runtime-worktree-push-target-cleanup'
import type { RuntimeLocalWorktreeRemovalFinishArgs } from './runtime-registered-local-worktree-removal'

/** The background job that finishes one interrupted removal on this host. */
export function interruptedLocalWorktreeRemovalJob(
  record: WorktreeRemovalRecord,
  host: InterruptedWorktreeRemovalHost,
  mode: 'startup' | 'retry' = 'retry'
): BackgroundWorktreeRemovalJob {
  return {
    run: async (stopSignal) => {
      const removedMeta = resolveWorktreeRemovalMetadata(
        host.store,
        record.repoId,
        record.worktreeId,
        LOCAL_EXECUTION_HOST_ID
      )
      const { result, notifyRemoved } = await finishInterruptedLocalWorktreeRemoval({
        record,
        store: host.store,
        stopSignal,
        removedMeta,
        acquireWatcherRemoval: (path) => {
          // Take the gate in the same tick as the loading fence so no spawn can enter between them.
          releaseStartupRemovalFence(record.worktreeId)
          return host.acquireWatcherRemoval(path)
        },
        closeWatchers: host.closeWatchers,
        mode,
        discardSubmoduleWork:
          mode === 'retry' && record.force && host.discardSubmoduleWork === true,
        stopPtys: host.stopPtys,
        preserveBranchHead: (result, fallbackHead) =>
          host.preservedBranchCleanup.preserveHead(result, fallbackHead),
        // remember() clears the cleanup target when no branch was preserved.
        finishRemoval: async (result, _rememberBranch, fallbackHead) => {
          host.preservedBranchCleanup.remember(
            record.worktreeId,
            LOCAL_EXECUTION_HOST_ID,
            result,
            fallbackHead,
            {
              pushTarget: removedMeta?.pushTarget,
              formerPushTargets: removedMeta?.formerPushTargets
            }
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
  'closeWatchers' | 'preserveBranchHead' | 'finishRemoval'
> & {
  store: RuntimeStore
  record: WorktreeRemovalRecord
  removedMeta: ReturnType<typeof resolveWorktreeRemovalMetadata>
  acquireWatcherRemoval: (path: string) => Promise<{ finish: (removed: boolean) => Promise<void> }>
  stopPtys?: () => Promise<void>
  stopSignal: AbortSignal
  mode: 'startup' | 'retry'
  discardSubmoduleWork: boolean
}

/** A force the user gave before Orca closed does not cover what was edited since. */
function mustKeepNewEdits({ mode, record }: InterruptedLocalWorktreeRemovalArgs): boolean {
  return mode === 'startup' && record.force
}

async function assertNoNewEdits(
  args: InterruptedLocalWorktreeRemovalArgs,
  options: GitWorktreeExecOptions
): Promise<void> {
  if (!mustKeepNewEdits(args)) {
    return
  }
  const { record, removedMeta, stopSignal } = args
  const { assertCheckoutUneditedSince } =
    await import('../../../git/worktrees/removal/changes-since-removal-request')
  await assertCheckoutUneditedSince(record.worktreePath, record.requestedAt, options)
  for (const member of removedMeta?.taskFolderMembers ?? []) {
    if (member.kind === 'git' && member.checkoutPath !== record.worktreePath) {
      await assertCheckoutUneditedSince(member.checkoutPath, record.requestedAt, {
        signal: stopSignal
      })
    }
  }
}

async function assertLeftoverUnchanged(args: InterruptedLocalWorktreeRemovalArgs): Promise<void> {
  if (!mustKeepNewEdits(args)) {
    return
  }
  const { record, stopSignal } = args
  const { leftoverChangedSince } =
    await import('../../../git/worktrees/removal/changes-since-removal-request')
  if (await leftoverChangedSince(record.worktreePath, record.requestedAt, stopSignal)) {
    throw new Error(ORPHANED_WORKTREE_DIRECTORY_MESSAGE)
  }
}

/** Finish from current Git/disk evidence; delete only moved-aside trash for unregistered folders. */
async function finishInterruptedLocalWorktreeRemoval(
  args: InterruptedLocalWorktreeRemovalArgs
): Promise<{ result: RemoveWorktreeResult; notifyRemoved: boolean }> {
  const { record, store, mode } = args
  const backgroundBranchProof = mode === 'startup'
  const repo = localRemovalRepo(store, record.repoId)
  if (!repo) {
    console.warn(`[worktrees] dropping removal of ${record.worktreePath}: its repo is gone`)
    return { result: {}, notifyRemoved: true }
  }
  const [
    { usesNativeWindowsRemoval },
    { deleteBranchOfUnregisteredWorktree, finishUnregisteredWorktreeRemoval },
    { checkoutRegistrationAfterTrash },
    { removeStaleLocalWorktreeRegistration },
    { assertResumedSubmodulesSafe, finishRuntimeLocalWorktreeRemoval },
    { restoreHalfDeletedCheckout },
    { runUnderWorktreeDeleteLimit }
  ] = await Promise.all([
    import('../../../git/worktrees/removal/windows-worktree-removal'),
    import('../../../git/worktrees/removal/worktree-removal'),
    import('../../../workspaces/removal/worktree-registration-after-trash'),
    import('../../../workspaces/removal/local-worktree-removal-recovery'),
    import('./runtime-local-worktree-removal-finish'),
    import('../../../git/worktrees/removal/half-deleted-checkout-restore'),
    import('../../../git/worktrees/removal/worktree-delete-limit')
  ])
  const localOptions = {
    ...getWorktreeRemovalGitOptions(store, repo, record.worktreePath),
    ...(record.checkoutRootId ? { checkoutRootId: record.checkoutRootId } : {})
  }
  const finishArgs: RuntimeLocalWorktreeRemovalFinishArgs = {
    store,
    savedPushTargets: {
      pushTarget: args.removedMeta?.pushTarget,
      formerPushTargets: args.removedMeta?.formerPushTargets
    },
    closeWatchers: args.closeWatchers,
    preserveBranchHead: args.preserveBranchHead,
    finishRemoval: args.finishRemoval,
    repo,
    localOptions,
    force: record.force,
    keepCompanionChanges: record.keepCompanionChanges,
    // Companions can change while the primary goes. No signal: a quit must not strand the ones left.
    beforeCompanionDelete: mustKeepNewEdits(args)
      ? async (path) => {
          const { assertCheckoutUneditedSince } =
            await import('../../../git/worktrees/removal/changes-since-removal-request')
          await assertCheckoutUneditedSince(path, record.requestedAt, {})
        }
      : undefined,
    allowUnverifiedPtyStop: args.discardSubmoduleWork,
    backgroundBranchProof,
    deleteBranch: record.deleteBranch,
    target: { id: record.worktreeId, instanceId: args.removedMeta?.instanceId }
  }
  const branch = record.branch ? { name: record.branch, head: record.head } : null
  const branchCleanupOptions = {
    ...localOptions,
    savedDetachedBranch: record.preservedBranch,
    deleteBranch: record.deleteBranch,
    backgroundBranchProof
  }
  const deleteUnregisteredBranch = () =>
    deleteBranchOfUnregisteredWorktree(repo.path, record.worktreePath, branch, branchCleanupOptions)
  const completeIfNotReplaced = async (
    result: RemoveWorktreeResult,
    checkRegistered: boolean
  ): Promise<{ result: RemoveWorktreeResult; notifyRemoved: boolean }> => {
    const registration = checkRegistered
      ? await checkoutRegistrationAfterTrash(record, { ...localOptions, signal: args.stopSignal })
      : 'absent'
    if (registration === 'absent') {
      await cleanupRemovedWorktreePushTarget(finishArgs)
      await args.finishRemoval(result, true, record.head)
    }
    return worktreeRemovalOutcome(result, registration)
  }

  // Once moved aside to trash, retry/resume deletes ONLY trashPath and never touches worktreePath.
  if (record.trashPath) {
    throwIfSignalAborted(args.stopSignal)
    const gate = await args.acquireWatcherRemoval(record.trashPath)
    let removed = false
    try {
      await removeWorktreeTrashPath(record.trashPath, args.stopSignal)
      removed = true
    } finally {
      await gate.finish(removed)
    }
    const result = await deleteUnregisteredBranch()
    return completeIfNotReplaced(result, true)
  }

  const optionsWithSignal = { ...localOptions, signal: args.stopSignal }
  const worktrees = await listVisibleWorktreeGraphSharedStrict(repo.path, optionsWithSignal)
  throwIfSignalAborted(args.stopSignal)
  let deletable = findRegisteredDeletableWorktree(
    repo.path,
    record.worktreePath,
    worktrees,
    CLIENT_REMOVAL_HOME
  )
  if (deletable && !isRecordedCheckout(deletable, record)) {
    throw differentCheckoutAtPathError(record.worktreePath)
  }
  const native = usesNativeWindowsRemoval(record.worktreePath, localOptions)
  const checkNotReplaced = () => assertCheckoutNotReplaced(record, localOptions)
  const markerOpts =
    record.gitdir !== undefined ? { expectedMarker: record.gitdir } : { forbidAnyMarker: true }
  // Branch and head match a checkout moved and recreated at this path; only its marker tells them apart.
  if (deletable) {
    await checkNotReplaced()
  }
  if (
    !native &&
    deletable &&
    (await waitForPromiseWithSignal(
      isPrunableGitFileWorktree(deletable, localOptions),
      args.stopSignal
    ))
  ) {
    throwIfSignalAborted(args.stopSignal)
    // Malformed `.git` registrations must keep their repair/prune refusal without touching files or admin records.
    await removeStaleLocalWorktreeRegistration({
      canonicalWorktreePath: deletable.path,
      repoPath: repo.path,
      localWorktreeGitOptions: localOptions,
      registeredWorktree: deletable,
      deleteBranch: false
    })
    deletable = null
  }
  // Check before teardown so refused folders retain terminals/watchers.
  if (deletable) {
    await assertResumedSubmodulesSafe(finishArgs, record, optionsWithSignal)
    await assertNoNewEdits(args, optionsWithSignal)
  }
  const leftover =
    !deletable && (await assertUnregisteredLeftoverRemovable(repo.path, record, worktrees))
  if (leftover && !record.force) {
    throw new Error(ORPHANED_WORKTREE_DIRECTORY_MESSAGE)
  }
  if (leftover) {
    await assertLeftoverIsRecordedCheckout(record, localOptions)
    await assertLeftoverUnchanged(args)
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
      if (mode === 'startup' && !record.force && record.gitdir) {
        // The clean check would take files the interrupted delete removed for the user's own changes.
        await runUnderWorktreeDeleteLimit(() =>
          restoreHalfDeletedCheckout(record.worktreePath, record.gitdir, {
            ...localOptions,
            checkoutDeleteSignal: args.stopSignal
          })
        )
        throwIfSignalAborted(args.stopSignal)
      }
    }
  } catch (error) {
    await gate.finish(false)
    throw error
  }
  if (deletable) {
    const accepted = deletable
    return finishRuntimeLocalWorktreeRemoval(
      finishArgs,
      accepted,
      gate,
      args.stopSignal,
      async () => {
        await assertResumedSubmodulesSafe(finishArgs, record, optionsWithSignal)
        await assertNoNewEdits(args, optionsWithSignal)
        await assertRegisteredCheckoutUnchanged(repo.path, accepted, optionsWithSignal)
        await checkNotReplaced()
      },
      markerOpts
    )
  }
  let result: RemoveWorktreeResult
  let removed = false
  try {
    // Teardown awaited: re-read Git so a checkout registered at or inside the folder since survives.
    if (
      leftover &&
      (await isLeftoverStillRemovable(repo.path, record, localOptions, args.stopSignal))
    ) {
      await assertLeftoverUnchanged(args)
      const rootState = await readCheckoutRootState(record.worktreePath, localOptions)
      throwIfSignalAborted(args.stopSignal)
      if (rootState.kind === 'directory') {
        const trashPath = await renameDirectoryToWorktreeTrash(record.worktreePath, {
          expectedRoot: rootState.identity,
          expectedMarker: record.gitdir
        })
        if (trashPath) {
          await recordWorktreeTrashPath(record.worktreeId, trashPath)
          record.trashPath = trashPath
          await removeWorktreeTrashPath(trashPath, args.stopSignal)
        }
      }
    }
    result = record.trashPath
      ? await deleteUnregisteredBranch()
      : await finishUnregisteredWorktreeRemoval(
          repo.path,
          record.worktreePath,
          branch,
          // Recheck after teardown awaits in case a checkout with `.git` appeared meanwhile.
          async () => {
            const { checkoutRootId, worktreePath } = record
            if (process.platform === 'darwin' && record.gitdir && checkoutRootId) {
              // The assert below reports whatever is still left.
              await removeHostDirectoryHoldingOnlyDsStore(
                worktreePath,
                async () => (await readFinderCleanupRootId(worktreePath)) === checkoutRootId
              ).catch(() => {})
            }
            return assertUnregisteredCheckoutMarkerAbsent(record, optionsWithSignal)
          },
          branchCleanupOptions
        )
    removed = true
  } finally {
    await gate.finish(removed)
  }
  return completeIfNotReplaced(result, true)
}

export function localRemovalRepo(store: RuntimeStore, repoId: string) {
  const owner = resolveWorktreeRemovalRepoOwner(store, repoId, LOCAL_EXECUTION_HOST_ID)
  return owner.kind === 'resolved' ? owner.repo : undefined
}
