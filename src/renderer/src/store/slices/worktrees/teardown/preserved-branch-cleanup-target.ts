import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import type { WorktreeOperationRoute } from '@/lib/workspace/ownership/worktree-operation-route'
import { preservedBranchCleanupKey } from '../../../../../../shared/git/branches/preserved-branch-cleanup'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { PreservedBranchCleanup } from '../../../../../../shared/git/branches/preserved-branch-cleanup'

const MAX_PRESERVED_BRANCH_TARGETS = 128

export const preservedBranchRuntimeTargetByCleanupKey = new Map<
  string,
  { cleanup: PreservedBranchCleanup; target: RuntimeClientTarget }
>()

export function rememberPreservedBranchCleanup(
  worktreeId: string,
  preservedBranch: RemoveWorktreeResult['preservedBranch'],
  hostId: ExecutionHostId | undefined,
  removalRoute: WorktreeOperationRoute | null,
  target: RuntimeClientTarget
): PreservedBranchCleanup | null {
  const cleanup = preservedBranch
    ? {
        worktreeId,
        branchName: preservedBranch.branchName,
        expectedHead: preservedBranch.head,
        ...(hostId ? { hostId } : {}),
        ...(removalRoute?.runtimeEnvironmentId
          ? { runtimeEnvironmentId: removalRoute.runtimeEnvironmentId }
          : {})
      }
    : null
  if (preservedBranch) {
    const key = preservedBranchCleanupKey(cleanup!)
    preservedBranchRuntimeTargetByCleanupKey.delete(key)
    preservedBranchRuntimeTargetByCleanupKey.set(key, {
      cleanup: cleanup!,
      target
    })
    if (preservedBranchRuntimeTargetByCleanupKey.size > MAX_PRESERVED_BRANCH_TARGETS) {
      const oldest = preservedBranchRuntimeTargetByCleanupKey.keys().next().value
      if (oldest !== undefined) {
        preservedBranchRuntimeTargetByCleanupKey.delete(oldest)
      }
    }
  }
  return cleanup
}
