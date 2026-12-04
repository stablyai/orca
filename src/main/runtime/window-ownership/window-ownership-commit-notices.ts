import {
  MAIN_WINDOW_KEY,
  cloneWindowClaim,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceOwnerTransferBatch } from '../../../shared/window-ownership/window-owner-resolution'
import type { TransferReason } from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'

export function sendOwnershipMovedNotices(params: {
  readonly ports: WindowOwnershipPorts
  readonly batches: readonly WorkspaceOwnerTransferBatch[]
  readonly reason: TransferReason
  readonly closedItem?: WindowClaim
  /** A closed tab window's tabs, so the receiver's toast can name and show them. */
  readonly closedTabIds?: readonly string[]
  readonly closingFromWindowKey?: string
}): void {
  const { ports, batches, reason, closedItem, closedTabIds, closingFromWindowKey } = params
  const tabIdsField = closedTabIds && closedTabIds.length > 0 ? { tabIds: [...closedTabIds] } : {}
  const notifyReceivingWindow = reason === 'window-closed' || reason === 'release'
  for (const batch of batches) {
    const notice = {
      workspaces: batch.workspaces,
      fromWindowKey: batch.fromWindowKey,
      toWindowKey: batch.toWindowKey,
      reason,
      ...(closedItem ? { closedItem: cloneWindowClaim(closedItem) } : {}),
      ...tabIdsField
    }
    if (ports.windows.isLive(batch.fromWindowKey)) {
      ports.windows.sendMoved(batch.fromWindowKey, notice)
    }
    if (
      notifyReceivingWindow &&
      batch.toWindowKey !== batch.fromWindowKey &&
      ports.windows.isLive(batch.toWindowKey)
    ) {
      ports.windows.sendMoved(batch.toWindowKey, notice)
    }
  }
  // An empty project window closing has no workspace diffs; still notify main so the return toast fires.
  if (
    notifyReceivingWindow &&
    batches.length === 0 &&
    closedItem &&
    closingFromWindowKey &&
    closingFromWindowKey !== MAIN_WINDOW_KEY &&
    ports.windows.isLive(MAIN_WINDOW_KEY)
  ) {
    ports.windows.sendMoved(MAIN_WINDOW_KEY, {
      workspaces: [],
      fromWindowKey: closingFromWindowKey,
      toWindowKey: MAIN_WINDOW_KEY,
      reason,
      closedItem: cloneWindowClaim(closedItem),
      ...tabIdsField
    })
  }
}
