import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { preservedBranchCleanupScopeKey } from '../../../../shared/git/branches/preserved-branch-cleanup'
import { withWorktreeRemoveStageSpan } from '../../../observability/instrumentation'
import { cleanupStoredWorktreeCompanions } from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { preservedBranchCleanupByScope } from './preserved-branch-cleanup'
import { invalidateAuthorizedRootsCacheForRepo } from './registered-worktree-roots-scoped-invalidation'
import { removeDeletedCheckoutMetadataAndTransientState } from './worktree-removal-ownership'
import type { RuntimeWorktreeLifecycleEvent } from '../../../runtime/workspaces/lifecycle/worktree-lifecycle-event'
import { flushDeletedWorkspaceTombstone } from '../../../workspaces/cleanup/chat-history/deleted-workspace-tombstones'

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

/** Tells listeners the checkout is gone, then saves what they recorded before the removal record clears. */
export async function announceRemoved(
  context: WorktreeIpcContext,
  event: Extract<RuntimeWorktreeLifecycleEvent, { kind: 'removed' }>
): Promise<void> {
  context.options?.onWorktreeLifecycle?.(event)
  await flushDeletedWorkspaceTombstone(context.store)
}
