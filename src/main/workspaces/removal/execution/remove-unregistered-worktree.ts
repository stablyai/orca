import { removeWorktree } from '../../../git/worktrees/removal/worktree-removal'
import { invalidateSparseCheckoutState } from '../../../git/worktrees/sparse-checkout/worktree-sparse-checkout-cache'
import { tryRemoveEmptyHostDirectory } from '../../../git/worktrees/removal/prunable-worktree-registration-removal'
import { cleanupStoredWorktreeCompanions } from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import {
  canFinishDeleteWithoutRow,
  orcaStillListsWorktree
} from '../../../runtime/workspaces/removal/removed-local-worktree-proof'
import { dropOrcaCreatedAgentTrustForRemovedWorktree } from '../../../runtime/workspaces/removal/worktree-removal-agent-trust-cleanup'
import { usesNativeWindowsRemoval } from '../../../git/worktrees/removal/windows-worktree-removal'
import type { Repo } from '#shared/repository/repo-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { LocalProjectWorktreeGitOptions } from '../../execution-host/project-runtime-git-options'
import { preservedBranchCleanupScopeKey } from '#shared/git/branches/preserved-branch-cleanup'
import {
  assertWorktreeDoesNotContainRegisteredWorktree,
  canCleanupUnregisteredOrcaWorktreeDirectory,
  isDangerousWorktreeRemovalPath,
  ORPHANED_WORKTREE_DIRECTORY_MESSAGE,
  UNREGISTERED_MISSING_WORKTREE_MESSAGE
} from '../worktree-removal-safety'
import { resolveWorktreeRemovalHomeForHost } from '../worktree-removal-execution-host-route'
import { removeLocalWorktreePath } from '../local-worktree-filesystem'
import { provesLocalOrphanedWorktree } from '../local-orphaned-worktree-proof'
import {
  captureAcceptedCheckoutGuard,
  proveOrphanedCheckoutGuard,
  readCheckoutMarkerState,
  readCheckoutRootState,
  type ProvenOrphanCheckoutGuard
} from '../worktree-removal-gitdir-identity'
import { clearFailedWorktreeRemovalRecord } from '../worktree-removal-table'
import { shouldDeleteWorkspaceBranch } from '../should-delete-workspace-branch'
import { cleanupUnusedWorktreePushTargetRemote } from '../../../git/remotes/worktree-push-target-reconciliation'
import { notifyWorktreesChanged } from '../../catalog/worktree-change-notifications'
import { invalidateAuthorizedRootsCache } from '../../authorized-roots/registered-worktree-roots-cache'
import { verifyLocalWorktreeCompanions } from './registered-local-worktree-purge'
import type { RemoveWorktreeArgs, WorktreeRemovalContext } from './worktree-removal-request'
import { preservedBranchCleanupByScope } from './preserved-branch-cleanup'
import {
  removeWorktreeMetadataAndTransientState,
  stopPtysForDestructiveWorktreeRemoval
} from './worktree-removal-ownership'
import { isAlreadyRemovedWorktreePath } from '../worktree-removal-filesystem'
import { hasEffectiveArchiveScriptAsync } from '../../../workspace-hooks/archive-hook-config-lookup'

type UnregisteredRemoval = {
  context: WorktreeRemovalContext
  args: RemoveWorktreeArgs
  repo: Repo
  repoId: string
  worktreePath: string
  removalHostId: ExecutionHostId
  removalHome: ReturnType<typeof resolveWorktreeRemovalHomeForHost>
  registeredWorktrees: GitWorktreeInfo[]
  removedMeta: WorktreeMeta | undefined
  localWorktreeGitOptions: LocalProjectWorktreeGitOptions
}

export async function removeUnregisteredWorktree({
  context,
  args,
  repo,
  repoId,
  worktreePath,
  removalHostId,
  registeredWorktrees,
  removedMeta,
  localWorktreeGitOptions
}: Omit<UnregisteredRemoval, 'removalHome'>): Promise<RemoveWorktreeResult> {
  const removal: UnregisteredRemoval = {
    context,
    args,
    repo,
    repoId,
    worktreePath,
    removalHostId,
    removalHome: resolveWorktreeRemovalHomeForHost(removalHostId),
    registeredWorktrees,
    removedMeta,
    localWorktreeGitOptions
  }
  if (!args.requireMissingCheckout) {
    const orphanGuard = await proveOrphanedCheckout(removal)
    const markerAbsent = !orphanGuard && (await isCheckoutMarkerAbsent(removal))
    const isOwnedWindowsCheckout =
      usesNativeWindowsRemoval(worktreePath, localWorktreeGitOptions) &&
      removedMeta &&
      !markerAbsent
    if (orphanGuard || isOwnedWindowsCheckout) {
      await deleteLeftoverCheckout(removal, orphanGuard)
      return forgetRemovedWorktree(removal, 'not-attempted')
    }
  }
  const pathMissing = args.requireMissingCheckout
    ? await isCheckoutRootAbsent(removal)
    : await isAlreadyRemovedWorktreePath(worktreePath, localWorktreeGitOptions)
  if (args.requireMissingCheckout && !pathMissing) {
    return { replacementCheckoutAtPath: true }
  }
  if (pathMissing) {
    if (isUnforcedDeleteWithoutRow(removal)) {
      if (
        !(await canFinishDeleteWithoutRow(
          context.store,
          args.worktreeId,
          removalHostId,
          registeredWorktrees
        ))
      ) {
        // Without persisted ownership, require renderer recovery approval before deleting unregistered state.
        throw new Error(UNREGISTERED_MISSING_WORKTREE_MESSAGE)
      }
      await dropProvenGoneCheckoutTrust(removal)
    } else {
      // The other repositories are still on disk even though this checkout is gone.
      await verifyLocalWorktreeCompanions(context, args, worktreePath, removalHostId)
    }
    if (args.requireMissingCheckout) {
      await stopWorktreePtys(removal)
      if (!(await isCheckoutRootAbsent(removal))) {
        return { replacementCheckoutAtPath: true }
      }
    }
    if (isUnforcedDeleteWithoutRow(removal)) {
      // Any companions listed by now belong to a replacement checkout.
      return forgetRemovedWorktree(removal, 'checkout-missing')
    }
    // Persisted metadata proves an already-missing path was Orca-owned; cleanup needs no force.
    await cleanupStoredWorktreeCompanions(context.store, args.worktreeId, worktreePath, {
      discardSubmoduleWork: args.allowUnverifiedPtyStop,
      force: args.force,
      deleteBranch: shouldDeleteWorkspaceBranch(removedMeta),
      hostId: removalHostId,
      isRetry: true
    })
    return forgetRemovedWorktree(removal, 'checkout-missing')
  }
  if (removedMeta && !isDangerousRemoval(removal) && (await isCheckoutMarkerAbsent(removal))) {
    await deleteDirectoryWithoutCheckout(removal)
    return forgetRemovedWorktree(removal, 'checkout-missing')
  }
  throw new Error(`Refusing to delete unregistered worktree path: ${worktreePath}`)
}

function isUnforcedDeleteWithoutRow({ args, removedMeta }: UnregisteredRemoval): boolean {
  return !args.force && !removedMeta
}

/** Runs before the last checkout check, so a replacement never inherits this trust, even if that check throws. */
async function dropProvenGoneCheckoutTrust(removal: UnregisteredRemoval): Promise<void> {
  const { context, args, removalHostId } = removal
  const rowHostId = context.store.getWorktreeMeta(args.worktreeId)?.hostId
  if (!rowHostId || rowHostId === removalHostId) {
    await dropOrcaCreatedAgentTrustForRemovedWorktree(args.worktreeId)
  }
}

function isDangerousRemoval({ worktreePath, repo, removalHome }: UnregisteredRemoval): boolean {
  return isDangerousWorktreeRemovalPath(worktreePath, repo.path, removalHome)
}

async function isCheckoutMarkerAbsent(removal: UnregisteredRemoval): Promise<boolean> {
  const { worktreePath, localWorktreeGitOptions } = removal
  return (await readCheckoutMarkerState(worktreePath, localWorktreeGitOptions)).kind === 'absent'
}

async function isCheckoutRootAbsent(removal: UnregisteredRemoval): Promise<boolean> {
  const { worktreePath, localWorktreeGitOptions } = removal
  return (await readCheckoutRootState(worktreePath, localWorktreeGitOptions)).kind === 'absent'
}

/** Null unless Orca made this directory and it is proven to be nobody's worktree now. */
async function proveOrphanedCheckout(
  removal: UnregisteredRemoval
): Promise<ProvenOrphanCheckoutGuard | null> {
  const { worktreePath, repo, removalHome, removedMeta, localWorktreeGitOptions } = removal
  if (
    !canCleanupUnregisteredOrcaWorktreeDirectory({ meta: removedMeta }) ||
    isDangerousRemoval(removal)
  ) {
    return null
  }
  return proveOrphanedCheckoutGuard(worktreePath, localWorktreeGitOptions, () =>
    provesLocalOrphanedWorktree(worktreePath, repo.path, localWorktreeGitOptions, removalHome)
  )
}

/** Deletes a directory whose checkout git no longer lists, only while its identity still matches. */
async function deleteLeftoverCheckout(
  removal: UnregisteredRemoval,
  orphanGuard: ProvenOrphanCheckoutGuard | null
): Promise<void> {
  const { args, repo, worktreePath, registeredWorktrees, localWorktreeGitOptions } = removal
  assertWorktreeDoesNotContainRegisteredWorktree(worktreePath, registeredWorktrees)
  if (orphanGuard && !args.force) {
    throw new Error(ORPHANED_WORKTREE_DIRECTORY_MESSAGE)
  }
  const deletionGuard: ProvenOrphanCheckoutGuard = orphanGuard ?? {
    markerLast: true,
    ...(await captureAcceptedCheckoutGuard(worktreePath, localWorktreeGitOptions)).markerOptions
  }
  await withWorktreeReleased(removal, async () => {
    await (usesNativeWindowsRemoval(worktreePath, localWorktreeGitOptions)
      ? removeWorktree(repo.path, worktreePath, args.force ?? false, {
          ...localWorktreeGitOptions,
          ...deletionGuard,
          deleteBranch: false,
          knownRemovedWorktree: null
        })
      : removeLocalWorktreePath(worktreePath, localWorktreeGitOptions, undefined, deletionGuard))
  })
}

/** Removes a directory that holds no checkout if it is empty, and keeps any files in it. */
async function deleteDirectoryWithoutCheckout(removal: UnregisteredRemoval): Promise<void> {
  const { worktreePath, registeredWorktrees, localWorktreeGitOptions } = removal
  assertWorktreeDoesNotContainRegisteredWorktree(worktreePath, registeredWorktrees)
  await withWorktreeReleased(removal, async () => {
    await tryRemoveEmptyHostDirectory(worktreePath, localWorktreeGitOptions)
    if (!(await isCheckoutMarkerAbsent(removal))) {
      throw new Error(`Worktree path appeared during deletion: ${worktreePath}. Retry deletion.`)
    }
  })
}

/** Runs a deletion with the worktree's file watchers and terminals out of the way. */
async function withWorktreeReleased(
  removal: UnregisteredRemoval,
  deleteDirectory: () => Promise<void>
): Promise<void> {
  const removalGate = await removal.context.runtime.parts.commands.acquireFileWatcherRemoval(
    removal.worktreePath
  )
  let removalCompleted = false
  try {
    await stopWorktreePtys(removal)
    await deleteDirectory()
    removalCompleted = true
  } finally {
    await removalGate.finish(removalCompleted)
  }
}

async function stopWorktreePtys({ context, args }: UnregisteredRemoval): Promise<void> {
  await stopPtysForDestructiveWorktreeRemoval(context.runtime, args.worktreeId, {
    allowUnverifiedStop: args.allowUnverifiedPtyStop
  })
}

/** Drops what Orca still holds about a worktree whose directory is gone. */
async function forgetRemovedWorktree(
  removal: UnregisteredRemoval,
  archiveHookSkipReason: 'not-attempted' | 'checkout-missing'
): Promise<RemoveWorktreeResult> {
  const { args, repo, repoId, worktreePath, removalHostId } = removal
  const { mainWindow, store, runtime } = removal.context
  invalidateSparseCheckoutState(repo.path, worktreePath)
  await cleanupUnusedWorktreePushTargetRemote(
    repo.path,
    args.worktreeId,
    removal.removedMeta,
    store,
    removal.localWorktreeGitOptions
  )
  invalidateAuthorizedRootsCache()
  // A checkout can appear after the proof. Read its row last: nothing may await between that and the purge.
  if (
    isUnforcedDeleteWithoutRow(removal) &&
    (!(await isCheckoutRootAbsent(removal)) ||
      orcaStillListsWorktree(store, repoId, args.worktreeId))
  ) {
    return { replacementCheckoutAtPath: true }
  }
  runtime.parts.workspaces.clearOptimisticReconcileToken(args.worktreeId)
  clearFailedWorktreeRemovalRecord(args.worktreeId)
  await removeWorktreeMetadataAndTransientState(
    { store, runtime },
    args.worktreeId,
    removalHostId,
    args.snapshotPruneBatchId,
    // Already dropped after the proof; a second drop could take a new checkout's grant.
    { dropAgentTrust: !isUnforcedDeleteWithoutRow(removal) }
  )
  preservedBranchCleanupByScope.delete(
    preservedBranchCleanupScopeKey({ worktreeId: args.worktreeId, hostId: removalHostId })
  )
  notifyWorktreesChanged(mainWindow, repoId)
  return (await hasEffectiveArchiveScriptAsync(repo))
    ? { archiveHookSkipped: { reason: archiveHookSkipReason } }
    : {}
}
