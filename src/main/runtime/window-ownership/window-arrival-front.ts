import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowWorkspaceRef
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceOwnerDiff } from '../../../shared/window-ownership/window-owner-resolution'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

/** The moving workspace that is in front in its window, which picks another once it is gone. */
export function movedFrontWorkspace(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  diff: WorkspaceOwnerDiff,
  targetWindowKey: string
): WindowWorkspaceRef | null {
  for (const { fromWindowKey, toWindowKey, workspaces } of diff.batches) {
    const front =
      fromWindowKey === MAIN_WINDOW_KEY
        ? ports.catalog.getMainActiveWorkspace()
        : state.viewsByWindow.get(fromWindowKey)?.activeWorkspace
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
