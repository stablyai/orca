import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  parseWindowClaim
} from '../../../shared/window-ownership/window-claims'
import { planWindowMoveDestinations } from '../../../shared/window-ownership/window-move-planner'
import {
  indexClaimOwners,
  ownerByWorkspaceRecord
} from '../../../shared/window-ownership/window-owner-resolution'
import type { WindowMoveDestinationsResult } from '../../../shared/window-ownership/window-ownership-contracts'
import { resolveClaimReleaseOwner } from '../../../shared/window-ownership/window-release-owners'
import { describeOwnedWindowTitle, mainWindowLabelFor } from './window-ownership-listing'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import { validateWindowClaimRequest } from './window-ownership-validation'

/**
 * Compute accepted Move-to-Window destinations via the shared planner and main's live validator so
 * RPC results match menus and drag-drop rules.
 */
export function computeWindowMoveDestinations(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  rawItem: unknown
): WindowMoveDestinationsResult {
  const parsed = parseWindowClaim(rawItem)
  if (!parsed || parsed.kind === 'group') {
    return { currentOwnerWindowKey: MAIN_WINDOW_KEY, canOpenInNewWindow: false, destinations: [] }
  }

  const windows = state.currentWindowClaims()
  const ownerByWorkspace = ownerByWorkspaceRecord(state.applied)
  const validation = validateWindowClaimRequest(
    state.claimsByWindow,
    ports,
    parsed,
    'new-window',
    undefined,
    state.closingWindows
  )
  const item = validation.ok ? validation.claim : parsed

  const itemId = claimItemIdentity(item)
  const directWindowKey = state.claimByItem.get(itemId)
  const existingClaim =
    directWindowKey !== undefined
      ? state.claimsByWindow
          .get(directWindowKey)
          ?.find((entry) => claimItemIdentity(entry) === itemId)
      : undefined
  const releaseOwnerWindowKey =
    validation.ok && directWindowKey && directWindowKey !== MAIN_WINDOW_KEY && existingClaim
      ? resolveClaimReleaseOwner(
          indexClaimOwners(windows),
          existingClaim,
          state.computeRootsForClaims(ports, windows)
        )
      : undefined

  return planWindowMoveDestinations({
    item,
    windows,
    ownerByWorkspace,
    ...(releaseOwnerWindowKey !== undefined ? { releaseOwnerWindowKey } : {}),
    availability: { available: validation.ok },
    isWindowLive: (windowKey) =>
      ports.windows.isLive(windowKey) && !state.closingWindows.has(windowKey),
    mainWindowLabel: mainWindowLabelFor(ports),
    fallbackWindowLabel: (windowKey) => describeOwnedWindowTitle(state, ports, windowKey)
  })
}
