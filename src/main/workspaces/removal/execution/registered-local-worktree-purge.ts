import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { preservedBranchCleanupScopeKey } from '#shared/git/branches/preserved-branch-cleanup'
import { withWorktreeRemoveStageSpan } from '../../../observability/instrumentation'
import {
  assertStoredWorktreeCompanionsClean,
  cleanupStoredWorktreeCompanions
} from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import type { RemoveWorktreeArgs, WorktreeRemovalContext } from './worktree-removal-request'
import { preservedBranchCleanupByScope } from './preserved-branch-cleanup'
import { invalidateAuthorizedRootsCacheForRepo } from '../../authorized-roots/registered-worktree-roots-scoped-invalidation'
import { removeDeletedCheckoutMetadataAndTransientState } from './worktree-removal-ownership'

export function verifyLocalWorktreeCompanions(
  context: WorktreeRemovalContext,
  args: RemoveWorktreeArgs,
  path: string,
  host: ExecutionHostId,
  mounts?: Promise<string[]>
): Promise<void> {
  return assertStoredWorktreeCompanionsClean(
    context.store,
    args.worktreeId,
    path,
    args.force,
    host,
    args.allowUnverifiedPtyStop,
    { mounts }
  )
}

export async function purgeRemovedLocalWorktree(input: {
  context: WorktreeRemovalContext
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
    discardSubmoduleWork: args.allowUnverifiedPtyStop,
    force: args.force,
    deleteBranch,
    hostId: removalHostId
  })
  await input.cleanupPushTarget()
  context.runtime.parts.workspaces.clearOptimisticReconcileToken(args.worktreeId)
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
