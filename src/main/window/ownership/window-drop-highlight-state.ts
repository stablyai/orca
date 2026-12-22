import { planTabDrop } from '../../../shared/window-ownership/tab-window-destinations'
import { indexWindowClaims } from '../../../shared/window-ownership/window-claim-conflicts'
import {
  workspaceIdentityOf,
  type WindowOwnershipSnapshot,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { planWindowMoveAction } from '../../../shared/window-ownership/window-move-planner'
import type {
  WindowDropHighlight,
  WindowDropHighlightItem,
  WindowDropTab
} from '../../../shared/window-ownership/window-ownership-contracts'

/** Null draws nothing: a tab let go there opens a window of its own instead. */
export function evaluateTargetHighlight(args: {
  readonly sourceWindowKey: string
  readonly targetWindowKey: string
  readonly items: readonly WindowDropHighlightItem[] | WindowDropTab
  readonly snapshot: WindowOwnershipSnapshot
  readonly isWindowLive: (windowKey: string) => boolean
  readonly isTransferring: (ws: WorkspaceIdentity) => boolean
}): WindowDropHighlight['state'] | null {
  if ('workspaceKey' in args.items) {
    if (args.isTransferring(workspaceIdentityOf(args.items.hostId, args.items.workspaceKey))) {
      return 'refused'
    }
    const plan = planTabDrop(args.snapshot, args.items, args.sourceWindowKey, args.targetWindowKey)
    if (plan === 'new-window') {
      return null
    }
    return plan === 'move' && args.isWindowLive(args.targetWindowKey) ? 'allowed' : 'refused'
  }
  if (args.items.length === 0) {
    return 'refused'
  }
  const claimIndex = indexWindowClaims(args.snapshot.claims)
  for (const item of args.items) {
    const action = planWindowMoveAction(
      {
        item: item.claim,
        windows: args.snapshot.claims,
        claimIndex,
        ownerByWorkspace: args.snapshot.ownerByWorkspace,
        releaseOwnerByWorkspace: args.snapshot.releaseOwnerByWorkspace,
        availability: item.availability,
        isWindowLive: args.isWindowLive
      },
      args.targetWindowKey,
      { sourceWindowKey: args.sourceWindowKey }
    )
    if (action.action === 'refuse') {
      return 'refused'
    }
  }
  return 'allowed'
}
