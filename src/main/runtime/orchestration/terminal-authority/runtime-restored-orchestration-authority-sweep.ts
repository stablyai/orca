import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getLocalPtyBackendId,
  type LocalPtyBackendId
} from '../../../../shared/terminal/pty/lifecycle/pty-backend-id'
import type { RestoredOrchestrationAuthorityReceipt } from './orchestration-compatibility-authority'

/** Retire only from completed provider absence proofs; failed listings cannot revoke handles the relay may still reach. */
export function retireOrchestrationAuthorityAbsentFromInventory(
  receiptsByPtyId: Map<string, RestoredOrchestrationAuthorityReceipt>,
  {
    queriedHostIds,
    allLivePtyIds,
    connectionId,
    localBackend
  }: {
    queriedHostIds: ReadonlySet<ExecutionHostId>
    allLivePtyIds: ReadonlySet<string>
    connectionId?: string | null
    localBackend?: LocalPtyBackendId
  }
): void {
  for (const [ptyId, receipt] of receiptsByPtyId) {
    const receiptHostId =
      receipt.hostScope.kind === 'ssh'
        ? toSshExecutionHostId(receipt.hostScope.targetId)
        : LOCAL_EXECUTION_HOST_ID
    const inScope =
      (queriedHostIds.has(receiptHostId) ||
        (receiptHostId === LOCAL_EXECUTION_HOST_ID &&
          localBackend === getLocalPtyBackendId(ptyId))) &&
      (connectionId === undefined ||
        (connectionId === null && receipt.hostScope.kind !== 'ssh') ||
        (typeof connectionId === 'string' &&
          receipt.hostScope.kind === 'ssh' &&
          receipt.hostScope.targetId === connectionId))
    if (inScope && !allLivePtyIds.has(ptyId)) {
      receiptsByPtyId.delete(ptyId)
    }
  }
}
