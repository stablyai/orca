import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import type { WorktreeOperationRoute } from '@/lib/workspace/ownership/worktree-operation-route'
import { preservedBranchCleanupKey } from '../../../../../../shared/git/branches/preserved-branch-cleanup'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { PreservedBranchCleanup } from '../../../../../../shared/git/branches/preserved-branch-cleanup'

export const preservedBranchRuntimeTargetByCleanupKey = new Map<
  string,
  { cleanup: PreservedBranchCleanup; target: RuntimeClientTarget }
>()

export function rememberPreservedBranchCleanup(
  worktreeId: string,
  preservedBranch: NonNullable<RemoveWorktreeResult['preservedBranch']>,
  hostId: ExecutionHostId | undefined,
  removalRoute: WorktreeOperationRoute | null,
  target: RuntimeClientTarget
): () => void {
  const cleanup = {
    worktreeId,
    branchName: preservedBranch.branchName,
    expectedHead: preservedBranch.head,
    ...(hostId ? { hostId } : {}),
    ...(removalRoute?.runtimeEnvironmentId
      ? { runtimeEnvironmentId: removalRoute.runtimeEnvironmentId }
      : {})
  }
  const key = preservedBranchCleanupKey(cleanup)
  preservedBranchRuntimeTargetByCleanupKey.set(key, { cleanup, target })
  return () => {
    if (preservedBranchRuntimeTargetByCleanupKey.get(key)?.cleanup === cleanup) {
      preservedBranchRuntimeTargetByCleanupKey.delete(key)
    }
  }
}
