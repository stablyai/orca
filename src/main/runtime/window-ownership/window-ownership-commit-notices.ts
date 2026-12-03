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
  readonly closingFromWindowKey?: string
}): void {
  const { ports, batches, reason, closedItem, closingFromWindowKey } = params
  const notifyReceivingWindow = reason === 'window-closed' || reason === 'release'
  for (const batch of batches) {
    const editorDrafts = ports.catalog.readEditorDraftsForWorkspaces?.(batch.workspaces)
    const hasTransferredDrafts = Boolean(editorDrafts && editorDrafts.length > 0)
    const notice = {
      workspaces: batch.workspaces,
      fromWindowKey: batch.fromWindowKey,
      toWindowKey: batch.toWindowKey,
      reason,
      ...(closedItem ? { closedItem: cloneWindowClaim(closedItem) } : {}),
      ...(hasTransferredDrafts ? { editorDrafts } : {})
    }
    if (ports.windows.isLive(batch.fromWindowKey)) {
      ports.windows.sendMoved(batch.fromWindowKey, notice)
    }
    if (
      (notifyReceivingWindow || hasTransferredDrafts) &&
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
      closedItem: cloneWindowClaim(closedItem)
    })
  }
}
