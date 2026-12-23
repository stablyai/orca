import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowWorkspaceRef
} from '../../../shared/window-ownership/window-claims'
import type { ClaimCause } from '../../../shared/window-ownership/window-ownership-contracts'
import type { WorkspaceOwnerDiff } from '../../../shared/window-ownership/window-owner-resolution'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

/** A move without a cause comes from the user's own menus. */
export type MoveRequest = { readonly cause?: ClaimCause; readonly select?: boolean }

/** Whether a move changes what its window shows: the caller's choice, else only a user's move does. A new window has nothing of its own to keep. */
export function showsArrival({ cause, select }: MoveRequest, isNewWindow = false): boolean {
  return select ?? (isNewWindow || cause !== 'agent')
}

/** Bring the window a move ended in forward; only a user's move takes the keyboard, and none does once quitting. */
export function presentArrival(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  windowKey: string,
  { cause }: MoveRequest
): void {
  if (!state.frozenForQuit) {
    ports.windows.focusWindow(windowKey, cause === 'agent' ? 'show-inactive' : 'focus')
  }
}

function frontWorkspaceOf(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  windowKey: string
): WindowWorkspaceRef | null {
  return windowKey === MAIN_WINDOW_KEY
    ? ports.catalog.getMainActiveWorkspace()
    : (state.viewsByWindow.get(windowKey)?.activeWorkspace ?? null)
}

/** The moving workspace that is in front in its window, which picks another once it is gone. */
export function movedFrontWorkspace(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  diff: WorkspaceOwnerDiff,
  targetWindowKey: string
): WindowWorkspaceRef | null {
  for (const { fromWindowKey, toWindowKey, workspaces } of diff.batches) {
    const front = frontWorkspaceOf(state, ports, fromWindowKey)
    if (
      front &&
      toWindowKey === targetWindowKey &&
      workspaces.includes(workspaceIdentityOf(front.hostId, front.workspaceKey))
    ) {
      return front
    }
  }
  return null
}

export function workspaceRefForClaim(claim: WindowClaim | undefined): WindowWorkspaceRef | null {
  if (claim?.kind === 'workspace') {
    return { hostId: claim.hostId, workspaceKey: claim.workspaceKey }
  }
  return claim?.kind === 'bot'
    ? { hostId: claim.hostId, workspaceKey: claim.homeWorkspaceKey }
    : null
}

/** Show `front` in the window the claims arrived in, else the first claim. A new window too: it starts before it owns them. */
export function selectArrival(
  ports: WindowOwnershipPorts,
  windowKey: string,
  claims: readonly WindowClaim[],
  front: WindowWorkspaceRef | null
): void {
  const ref = front ?? workspaceRefForClaim(claims[0])
  const isBot = claims.some(
    (claim) =>
      claim.kind === 'bot' &&
      claim.hostId === ref?.hostId &&
      claim.homeWorkspaceKey === ref.workspaceKey
  )
  if (ref) {
    ports.windows.selectWorkspace?.(
      windowKey,
      ref,
      isBot ? { providesInitialSurface: true } : undefined
    )
  }
}

export type WindowArrival = {
  readonly windowKey: string
  readonly claims: readonly WindowClaim[]
  readonly front: WindowWorkspaceRef | null
}

/** What each window that gets released work back shows of it. Unless sent to a window by name, work from several windows at once leaves one on what it has. */
export function releasedArrivals(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  diff: WorkspaceOwnerDiff,
  claims: readonly WindowClaim[],
  targetWindowKey?: string
): WindowArrival[] {
  if (targetWindowKey !== undefined) {
    const front = movedFrontWorkspace(state, ports, diff, targetWindowKey)
    return [{ windowKey: targetWindowKey, claims, front }]
  }
  return [...new Set(diff.batches.map(({ toWindowKey }) => toWindowKey))].flatMap((windowKey) => {
    const batches = diff.batches.filter(({ toWindowKey }) => toWindowKey === windowKey)
    const shown = batches.length > 1 ? frontWorkspaceOf(state, ports, windowKey) : null
    if (
      shown &&
      ports.catalog.findWorkspaceRow(shown.hostId, shown.workspaceKey).exists &&
      (state.applied.get(workspaceIdentityOf(shown.hostId, shown.workspaceKey)) ??
        MAIN_WINDOW_KEY) === windowKey
    ) {
      return []
    }
    const arrived = new Set(batches.flatMap(({ workspaces }) => workspaces))
    const isHere = (claim: WindowClaim): boolean => {
      const ref = workspaceRefForClaim(claim)
      return ref !== null && arrived.has(workspaceIdentityOf(ref.hostId, ref.workspaceKey))
    }
    const front = movedFrontWorkspace(state, ports, diff, windowKey)
    return [{ windowKey, claims: claims.filter(isHere), front }]
  })
}
