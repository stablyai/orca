import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  WorkspaceCleanupScanArgs,
  WorkspaceCleanupScanResult
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { callRuntimeRpcResponse } from '../../../runtime/rpc/calls/runtime-rpc-call'
import { captureRuntimeEnvironmentRequestRevision } from '../../../runtime/rpc/environment-revisions/runtime-environment-revision'
import { createWorktreeRegistrationRemovalProof } from '../worktrees/teardown/worktree-registration-removal-proof'

export async function scanOwnedWorkspaceCleanup(
  target: RuntimeClientTarget,
  args: WorkspaceCleanupScanArgs,
  options: { timeoutMs?: number; signal?: AbortSignal; reuseRecentCompatibilityFailure?: boolean }
) {
  const pairingRevision =
    target.kind === 'environment'
      ? captureRuntimeEnvironmentRequestRevision(target.environmentId)
      : undefined
  const response = await callRuntimeRpcResponse<WorkspaceCleanupScanResult>(
    target,
    'workspaceCleanup.scan',
    args,
    { ...options, abortableLocal: true, expectedEnvironmentPairingRevision: pairingRevision }
  )
  return {
    scan: response.result,
    proof: createWorktreeRegistrationRemovalProof(
      target,
      response._meta.runtimeId,
      response.result.candidates
        .filter((candidate) => candidate.git.checkoutMissing)
        .map((candidate) => candidate.worktreeId),
      pairingRevision
    )
  }
}
