import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '#shared/execution-host/execution-host'
import type { RestoredOrchestrationAuthorityReceipt } from './orchestration-compatibility-authority'

export type TerminalInventoryScope = {
  queriedHostIds: ReadonlySet<ExecutionHostId>
  connectionId?: string | null
}

/** Whether this listing answered for the terminals on `hostId`. */
export function inventoryListedHost(
  { queriedHostIds, connectionId }: TerminalInventoryScope,
  hostId: string
): boolean {
  const host = canonicalExecutionHostId(hostId)
  return (
    host !== null &&
    queriedHostIds.has(host) &&
    (connectionId === undefined ||
      (connectionId === null && !host.startsWith('ssh:')) ||
      (typeof connectionId === 'string' && host === toSshExecutionHostId(connectionId)))
  )
}

/** Retire only from completed provider absence proofs; failed listings cannot revoke handles the relay may
 *  still reach. Returns the receipts it retired. */
export function retireOrchestrationAuthorityAbsentFromInventory(
  receiptsByPtyId: Map<string, RestoredOrchestrationAuthorityReceipt>,
  inventory: TerminalInventoryScope & { allLivePtyIds: ReadonlySet<string> }
): RestoredOrchestrationAuthorityReceipt[] {
  const retired: RestoredOrchestrationAuthorityReceipt[] = []
  for (const [ptyId, receipt] of receiptsByPtyId) {
    const receiptHostId =
      receipt.hostScope.kind === 'ssh'
        ? toSshExecutionHostId(receipt.hostScope.targetId)
        : LOCAL_EXECUTION_HOST_ID
    if (inventoryListedHost(inventory, receiptHostId) && !inventory.allLivePtyIds.has(ptyId)) {
      receiptsByPtyId.delete(ptyId)
      retired.push(receipt)
    }
  }
  return retired
}
