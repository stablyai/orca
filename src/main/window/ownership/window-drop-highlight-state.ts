import { planTabDrop } from '../../../shared/window-ownership/tab-window-destinations'
import {
  workspaceIdentityOf,
  type WindowOwnershipSnapshot,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { planWindowMoveActions } from '../../../shared/window-ownership/window-move-planner'
import type {
  WindowDropHighlight,
  WindowDropHighlightItem,
  WindowDropTab
} from '../../../shared/window-ownership/window-ownership-contracts'

export function evaluateTargetHighlight(args: {
  readonly sourceWindowKey: string
  readonly targetWindowKey: string
  readonly items: readonly WindowDropHighlightItem[] | WindowDropTab
  readonly snapshot: WindowOwnershipSnapshot
  readonly isWindowLive: (windowKey: string) => boolean
  readonly isTransferring: (ws: WorkspaceIdentity) => boolean
}): WindowDropHighlight['state'] {
  if ('workspaceKey' in args.items) {
    if (args.isTransferring(workspaceIdentityOf(args.items.hostId, args.items.workspaceKey))) {
      return 'refused'
    }
    const plan = planTabDrop(args.snapshot, args.items, args.sourceWindowKey, args.targetWindowKey)
    return plan === 'move' && args.isWindowLive(args.targetWindowKey) ? 'allowed' : 'refused'
  }
  if (args.items.length === 0) {
    return 'refused'
  }
  const planned = planWindowMoveActions(
    args.items,
    args.snapshot,
    args.targetWindowKey,
    args.sourceWindowKey,
    args.isWindowLive
  )
  return planned.some(({ action }) => action === 'refuse') ? 'refused' : 'allowed'
}

/** Whether letting go on the desktop would open a window with these. */
export function canOpenOwnWindow(args: {
  readonly sourceWindowKey: string
  readonly items: readonly WindowDropHighlightItem[] | WindowDropTab
  readonly snapshot: WindowOwnershipSnapshot
  readonly isTransferring: (ws: WorkspaceIdentity) => boolean
}): boolean {
  const { items, snapshot, sourceWindowKey } = args
  if ('workspaceKey' in items) {
    return (
      !args.isTransferring(workspaceIdentityOf(items.hostId, items.workspaceKey)) &&
      planTabDrop(snapshot, items, sourceWindowKey, null) === 'new-window'
    )
  }
  return (
    items.length > 0 &&
    planWindowMoveActions(items, snapshot, null, sourceWindowKey).every(
      ({ action }) => action !== 'refuse'
    )
  )
}
