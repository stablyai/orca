import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type {
  WorkspaceOwnerChange,
  WorkspaceOwnerTransferBatch
} from '../../../shared/window-ownership/window-owner-resolution'
import type { TransferReason } from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'

export function buildTransferBatches(
  changes: readonly WorkspaceOwnerChange[]
): WorkspaceOwnerTransferBatch[] {
  const byEdge = new Map<string, { from: string; to: string; workspaces: WorkspaceIdentity[] }>()
  for (const change of changes) {
    const edgeKey = `${change.fromWindowKey}\0${change.toWindowKey}`
    const existing = byEdge.get(edgeKey)
    if (existing) {
      existing.workspaces.push(change.workspace)
    } else {
      byEdge.set(edgeKey, {
        from: change.fromWindowKey,
        to: change.toWindowKey,
        workspaces: [change.workspace]
      })
    }
  }
  return [...byEdge.values()].map((edge) => ({
    fromWindowKey: edge.from,
    toWindowKey: edge.to,
    workspaces: edge.workspaces
  }))
}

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
