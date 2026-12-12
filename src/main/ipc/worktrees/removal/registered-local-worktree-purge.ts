import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { preservedBranchCleanupScopeKey } from '../../../../shared/git/branches/preserved-branch-cleanup'
import { withWorktreeRemoveStageSpan } from '../../../observability/instrumentation'
import {
  assertStoredWorktreeCompanionsClean,
  cleanupStoredWorktreeCompanions
} from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import { removeStaleLocalWorktreeRegistration } from '../../../workspaces/removal/local-worktree-removal-recovery'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { preservedBranchCleanupByScope } from './preserved-branch-cleanup'
import { invalidateAuthorizedRootsCacheForRepo } from './registered-worktree-roots-scoped-invalidation'
import { removeDeletedCheckoutMetadataAndTransientState } from './worktree-removal-ownership'

export async function purgeRemovedLocalWorktree(input: {
  context: WorktreeIpcContext
  args: RemoveWorktreeArgs
  repoId: string
  canonicalWorktreePath: string
  removalHostId: ExecutionHostId
  deleteBranch: boolean
  cleanupPushTarget: () => Promise<void>
  withStageSpans: boolean
}): Promise<void> {
  const { context, args, repoId, canonicalWorktreePath, removalHostId, deleteBranch } = input
  await cleanupStoredWorktreeCompanions(context.store, args.worktreeId, canonicalWorktreePath, {
    force: args.force,
    deleteBranch,
    hostId: removalHostId
  })
  await input.cleanupPushTarget()
  context.runtime.clearOptimisticReconcileToken(args.worktreeId)
  const purgeMetadata = () =>
    removeDeletedCheckoutMetadataAndTransientState(
      context,
      args.worktreeId,
      removalHostId,
      args.snapshotPruneBatchId
    )
  const invalidateRoots = () => invalidateAuthorizedRootsCacheForRepo(context.store, repoId)
  if (input.withStageSpans) {
    await withWorktreeRemoveStageSpan('metadata_purge', 'local', purgeMetadata)
    await withWorktreeRemoveStageSpan('cache_invalidation', 'local', async () => invalidateRoots())
  } else {
    await purgeMetadata()
    preservedBranchCleanupByScope.delete(
      preservedBranchCleanupScopeKey({ worktreeId: args.worktreeId, hostId: removalHostId })
    )
    invalidateRoots()
  }
}

/** Nested member worktrees must go before the anchor, or removing the anchor deletes their folders while git still lists them. */
export async function removeNestedMembers(
  context: WorktreeIpcContext,
  args: RemoveWorktreeArgs,
  canonicalWorktreePath: string,
  removalHostId: ExecutionHostId,
  deleteBranch: boolean
): Promise<void> {
  await cleanupStoredWorktreeCompanions(context.store, args.worktreeId, canonicalWorktreePath, {
    force: args.force,
    deleteBranch,
    hostId: removalHostId,
    nestedOnly: true
  })
}

/** Refuses removal while a companion checkout has uncommitted changes, unless forced. */
export async function assertCompanionsCleanForRemoval(
  context: WorktreeIpcContext,
  args: RemoveWorktreeArgs,
  canonicalWorktreePath: string,
  removalHostId: ExecutionHostId
): Promise<void> {
  await assertStoredWorktreeCompanionsClean(
    context.store,
    args.worktreeId,
    canonicalWorktreePath,
    args.force,
    removalHostId
  )
}

/** Removes a stale anchor registration after its nested members, for the same reason as removeNestedMembers. */
export async function removeStaleAfterNestedMembers(
  context: WorktreeIpcContext,
  args: RemoveWorktreeArgs,
  removalHostId: ExecutionHostId,
  input: Parameters<typeof removeStaleLocalWorktreeRegistration>[0]
): ReturnType<typeof removeStaleLocalWorktreeRegistration> {
  await removeNestedMembers(
    context,
    args,
    input.canonicalWorktreePath,
    removalHostId,
    input.deleteBranch
  )
  return removeStaleLocalWorktreeRegistration(input)
}
