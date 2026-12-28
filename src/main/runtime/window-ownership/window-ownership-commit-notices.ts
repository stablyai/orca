import { MAIN_WINDOW_KEY, type WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import type { WorkspaceOwnerTransferBatch } from '#shared/window-ownership/window-owner-resolution'
import type { TransferReason } from '#shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'

export function sendOwnershipMovedNotices(params: {
  readonly ports: WindowOwnershipPorts
  readonly batches: readonly WorkspaceOwnerTransferBatch[]
  readonly reason: TransferReason
  readonly removed?: ReadonlySet<WorkspaceIdentity>
}): void {
  const { ports, batches, reason, removed } = params
  for (const batch of batches) {
    if (!ports.windows.isLive(batch.fromWindowKey)) {
      continue
    }
    // A single release can include both removed workspaces and children that moved with a parent.
    if (reason === 'reparent' && removed && batch.toWindowKey === MAIN_WINDOW_KEY) {
      for (const [gone, workspaces] of Map.groupBy(batch.workspaces, (ws) => removed.has(ws))) {
        ports.windows.sendMoved(batch.fromWindowKey, {
          ...batch,
          workspaces,
          reason: gone ? 'item-gone' : reason
        })
      }
    } else {
      ports.windows.sendMoved(batch.fromWindowKey, { ...batch, reason })
    }
  }
}
