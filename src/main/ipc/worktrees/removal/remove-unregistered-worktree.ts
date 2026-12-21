import { removeWorktree } from '../../../git/worktrees/removal/worktree-removal'
import { invalidateSparseCheckoutState } from '../../../git/worktrees/sparse-checkout/worktree-sparse-checkout-cache'
import { tryRemoveEmptyHostDirectory } from '../../../git/worktrees/removal/prunable-worktree-registration-removal'
import { cleanupStoredWorktreeCompanions } from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import { usesNativeWindowsRemoval } from '../../../git/worktrees/removal/windows-worktree-removal'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import type { GitPushTarget, GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { preservedBranchCleanupScopeKey } from '../../../../shared/git/branches/preserved-branch-cleanup'
import {
  assertWorktreeDoesNotContainRegisteredWorktree,
  canCleanupUnregisteredOrcaWorktreeDirectory,
  isDangerousWorktreeRemovalPath,
  ORPHANED_WORKTREE_DIRECTORY_MESSAGE,
  UNREGISTERED_MISSING_WORKTREE_MESSAGE
} from '../../../workspaces/removal/worktree-removal-safety'
import { resolveWorktreeRemovalHomeForHost } from '../../../workspaces/removal/worktree-removal-execution-host-route'
import { removeLocalWorktreePath } from '../../../workspaces/removal/local-worktree-filesystem'
import { provesLocalOrphanedWorktree } from '../../../workspaces/removal/local-orphaned-worktree-proof'
import {
  captureAcceptedCheckoutGuard,
  proveOrphanedCheckoutGuard,
  readCheckoutMarkerState,
  readCheckoutRootState,
  type ProvenOrphanCheckoutGuard
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { clearFailedWorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-table'
import { cleanupUnusedWorktreePushTargetRemote } from '../worktree-remote'
import { notifyWorktreesChanged } from '../worktree-change-notifications'
import { invalidateAuthorizedRootsCache } from './registered-worktree-roots-cache'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { preservedBranchCleanupByScope } from './preserved-branch-cleanup'
import {
  removeDeletedCheckoutMetadataAndTransientState,
  stopPtysForDestructiveWorktreeRemoval
} from './worktree-removal-ownership'
import { isAlreadyRemovedWorktreePath } from './worktree-removal-filesystem'
import { hasEffectiveArchiveScriptAsync } from '../../../workspace-hooks/archive-hook-config-lookup'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { isTaskFolderNestedMember } from '../../../../shared/project/task-folder/task-folder-nested-members'
import { assertCompanionMembersCleanForRemoval } from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanliness'

export async function removeUnregisteredWorktree(
  context: WorktreeIpcContext,
  args: RemoveWorktreeArgs,
  repo: Repo,
  repoId: string,
  worktreePath: string,
  removalHostId: ExecutionHostId,
  registeredWorktrees: GitWorktreeInfo[],
  removedMeta: WorktreeMeta | undefined,
  removedPushTarget: GitPushTarget | undefined,
  localWorktreeGitOptions: LocalProjectWorktreeGitOptions
): Promise<RemoveWorktreeResult> {
  const { mainWindow, store, runtime } = context
  const removalHome = resolveWorktreeRemovalHomeForHost(removalHostId)
  let orphanGuard: ProvenOrphanCheckoutGuard | null = null
  if (
    !args.requireMissingCheckout &&
    canCleanupUnregisteredOrcaWorktreeDirectory({
      meta: removedMeta
    })
  ) {
    if (!isDangerousWorktreeRemovalPath(worktreePath, repo.path, removalHome)) {
      orphanGuard = await proveOrphanedCheckoutGuard(worktreePath, localWorktreeGitOptions, () =>
        provesLocalOrphanedWorktree(worktreePath, repo.path, localWorktreeGitOptions, removalHome)
      )
    }
  }
  const canCleanOrphanedDirectory = orphanGuard !== null
  const native = usesNativeWindowsRemoval(worktreePath, localWorktreeGitOptions)
  const markerAbsent =
    !args.requireMissingCheckout &&
    !canCleanOrphanedDirectory &&
    (await readCheckoutMarkerState(worktreePath, localWorktreeGitOptions)).kind === 'absent'
  if (
    !args.requireMissingCheckout &&
    (canCleanOrphanedDirectory || (native && removedMeta && !markerAbsent))
  ) {
    assertWorktreeDoesNotContainRegisteredWorktree(worktreePath, registeredWorktrees)
    if (canCleanOrphanedDirectory && !args.force) {
      throw new Error(ORPHANED_WORKTREE_DIRECTORY_MESSAGE)
    }
    const deletionGuard: ProvenOrphanCheckoutGuard = orphanGuard ?? {
      markerLast: true,
      ...(await captureAcceptedCheckoutGuard(worktreePath, localWorktreeGitOptions)).markerOptions
    }

    const removalGate = await runtime.acquireFileWatcherRemoval(worktreePath)
    let removalCompleted = false
    try {
      await stopPtysForDestructiveWorktreeRemoval(runtime, args.worktreeId, {
        allowUnverifiedStop: args.allowUnverifiedPtyStop
      })
      const nestedMembers = store
        ? (
            readWorktreeMetaForHost(store, args.worktreeId, removalHostId)?.taskFolderMembers ?? []
          ).filter((member) => isTaskFolderNestedMember(worktreePath, member))
        : []
      await assertCompanionMembersCleanForRemoval({
        members: nestedMembers,
        anchorCheckoutPath: worktreePath,
        force: args.force
      })
      await cleanupStoredWorktreeCompanions(store, args.worktreeId, worktreePath, {
        force: args.force,
        deleteBranch: removedMeta?.preserveBranchOnDelete !== true,
        hostId: removalHostId,
        nestedOnly: true
      })
      await (usesNativeWindowsRemoval(worktreePath, localWorktreeGitOptions)
        ? removeWorktree(repo.path, worktreePath, args.force ?? false, {
            ...localWorktreeGitOptions,
            ...deletionGuard,
            deleteBranch: false,
            knownRemovedWorktree: null
          })
        : removeLocalWorktreePath(worktreePath, localWorktreeGitOptions, undefined, deletionGuard))
      removalCompleted = true
    } finally {
      await removalGate.finish(removalCompleted)
    }
    invalidateSparseCheckoutState(repo.path, worktreePath)
    await cleanupUnusedWorktreePushTargetRemote(
      repo.path,
      args.worktreeId,
      removedPushTarget,
      store,
      localWorktreeGitOptions
    )
    invalidateAuthorizedRootsCache()
    runtime.clearOptimisticReconcileToken(args.worktreeId)
    clearFailedWorktreeRemovalRecord(args.worktreeId)
    await removeDeletedCheckoutMetadataAndTransientState(
      { store, runtime },
      args.worktreeId,
      removalHostId,
      args.snapshotPruneBatchId
    )
    preservedBranchCleanupByScope.delete(
      preservedBranchCleanupScopeKey({
        worktreeId: args.worktreeId,
        hostId: removalHostId
      })
    )
    notifyWorktreesChanged(mainWindow, repoId)
    return (await hasEffectiveArchiveScriptAsync(repo))
      ? { archiveHookSkipped: { reason: 'not-attempted' } }
      : {}
  }
  const pathMissing = args.requireMissingCheckout
    ? (await readCheckoutRootState(worktreePath, localWorktreeGitOptions)).kind === 'absent'
    : await isAlreadyRemovedWorktreePath(worktreePath, localWorktreeGitOptions)
  if (args.requireMissingCheckout && !pathMissing) {
    return { replacementCheckoutAtPath: true }
  }
  if (pathMissing) {
    if (!args.force && !removedMeta) {
      // Without persisted ownership, require renderer recovery approval before deleting unregistered state.
      throw new Error(UNREGISTERED_MISSING_WORKTREE_MESSAGE)
    }
    if (args.requireMissingCheckout) {
      await stopPtysForDestructiveWorktreeRemoval(runtime, args.worktreeId, {
        allowUnverifiedStop: args.allowUnverifiedPtyStop
      })
      if ((await readCheckoutRootState(worktreePath, localWorktreeGitOptions)).kind !== 'absent') {
        return { replacementCheckoutAtPath: true }
      }
    }
    // Persisted metadata proves an already-missing path was Orca-owned; cleanup needs no force.
    await cleanupStoredWorktreeCompanions(store, args.worktreeId, worktreePath, {
      force: args.force,
      deleteBranch: removedMeta?.preserveBranchOnDelete !== true,
      hostId: removalHostId,
      isRetry: true
    })
    invalidateSparseCheckoutState(repo.path, worktreePath)
    await cleanupUnusedWorktreePushTargetRemote(
      repo.path,
      args.worktreeId,
      removedPushTarget,
      store,
      localWorktreeGitOptions
    )
    invalidateAuthorizedRootsCache()
    runtime.clearOptimisticReconcileToken(args.worktreeId)
    clearFailedWorktreeRemovalRecord(args.worktreeId)
    await removeDeletedCheckoutMetadataAndTransientState(
      { store, runtime },
      args.worktreeId,
      removalHostId,
      args.snapshotPruneBatchId
    )
    preservedBranchCleanupByScope.delete(
      preservedBranchCleanupScopeKey({
        worktreeId: args.worktreeId,
        hostId: removalHostId
      })
    )
    notifyWorktreesChanged(mainWindow, repoId)
    return (await hasEffectiveArchiveScriptAsync(repo))
      ? { archiveHookSkipped: { reason: 'checkout-missing' } }
      : {}
  }
  if (
    removedMeta &&
    !isDangerousWorktreeRemovalPath(worktreePath, repo.path, removalHome) &&
    (await readCheckoutMarkerState(worktreePath, localWorktreeGitOptions)).kind === 'absent'
  ) {
    assertWorktreeDoesNotContainRegisteredWorktree(worktreePath, registeredWorktrees)
    const removalGate = await runtime.acquireFileWatcherRemoval(worktreePath)
    let removalCompleted = false
    try {
      await stopPtysForDestructiveWorktreeRemoval(runtime, args.worktreeId, {
        allowUnverifiedStop: args.allowUnverifiedPtyStop
      })
      await tryRemoveEmptyHostDirectory(worktreePath, localWorktreeGitOptions)
      if (
        (await readCheckoutMarkerState(worktreePath, localWorktreeGitOptions)).kind !== 'absent'
      ) {
        throw new Error(`Worktree path appeared during deletion: ${worktreePath}. Retry deletion.`)
      }
      removalCompleted = true
    } finally {
      await removalGate.finish(removalCompleted)
    }
    invalidateSparseCheckoutState(repo.path, worktreePath)
    await cleanupUnusedWorktreePushTargetRemote(
      repo.path,
      args.worktreeId,
      removedPushTarget,
      store,
      localWorktreeGitOptions
    )
    invalidateAuthorizedRootsCache()
    runtime.clearOptimisticReconcileToken(args.worktreeId)
    clearFailedWorktreeRemovalRecord(args.worktreeId)
    await removeDeletedCheckoutMetadataAndTransientState(
      { store, runtime },
      args.worktreeId,
      removalHostId,
      args.snapshotPruneBatchId
    )
    preservedBranchCleanupByScope.delete(
      preservedBranchCleanupScopeKey({
        worktreeId: args.worktreeId,
        hostId: removalHostId
      })
    )
    notifyWorktreesChanged(mainWindow, repoId)
    return (await hasEffectiveArchiveScriptAsync(repo))
      ? { archiveHookSkipped: { reason: 'checkout-missing' } }
      : {}
  }
  throw new Error(`Refusing to delete unregistered worktree path: ${worktreePath}`)
}
