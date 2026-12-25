import type { WorkspaceOwnerTransferBatch } from '../../../shared/window-ownership/window-owner-resolution'
import type { TransferReason } from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'

export function sendOwnershipMovedNotices(params: {
  readonly ports: WindowOwnershipPorts
  readonly batches: readonly WorkspaceOwnerTransferBatch[]
  readonly reason: TransferReason
}): void {
  const { ports, batches, reason } = params
  for (const batch of batches) {
    if (!ports.windows.isLive(batch.fromWindowKey)) {
      continue
    }
    ports.windows.sendMoved(batch.fromWindowKey, {
      workspaces: batch.workspaces,
      fromWindowKey: batch.fromWindowKey,
      toWindowKey: batch.toWindowKey,
      reason
    })
  }
}
