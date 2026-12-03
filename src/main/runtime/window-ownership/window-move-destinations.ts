import { releaseWindowClaims } from '../../../shared/window-ownership/window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  isStage1WindowClaim,
  parseWindowClaim,
  workspaceIdentityOf,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
import type {
  WindowMoveDestination,
  WindowMoveDestinationsResult
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { describeOwnedWindowTitle } from './window-ownership-listing'
import type { WindowOwnershipState } from './window-ownership-state'
import { validateWindowClaimRequest } from './window-ownership-validation'

export const MAIN_WINDOW_LABEL = 'Main Window'
export const NEW_WINDOW_LABEL = 'New Window'

/**
 * Compute accepted Move-to-Window destinations directly from O1's claim validator and ownership
 * resolution so menu entries can never drift from what the service accepts.
 */
export function computeWindowMoveDestinations(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  rawItem: WindowClaim
): WindowMoveDestinationsResult {
  const parsed = parseWindowClaim(rawItem)
  if (!parsed || !isStage1WindowClaim(parsed)) {
    return { currentOwnerWindowKey: MAIN_WINDOW_KEY, canOpenInNewWindow: false, destinations: [] }
  }

  const itemId = claimItemIdentity(parsed)
  const directClaimWindowKey = state.claimByItem.get(itemId)
  const currentOwnerWindowKey =
    parsed.kind === 'workspace'
      ? (state.applied.get(workspaceIdentityOf(parsed.hostId, parsed.workspaceKey)) ??
        MAIN_WINDOW_KEY)
      : (directClaimWindowKey ?? MAIN_WINDOW_KEY)

  const newWindowValidation = validateWindowClaimRequest(
    state.claimsByWindow,
    ports,
    parsed,
    'new-window'
  )
  if (!newWindowValidation.ok) {
    return { currentOwnerWindowKey, canOpenInNewWindow: false, destinations: [] }
  }

  const normalizedClaim = newWindowValidation.claim
  const directClaims =
    directClaimWindowKey !== undefined ? state.claimsByWindow.get(directClaimWindowKey) : undefined
  const alreadySoleClaimOfOwnWindow =
    directClaimWindowKey !== undefined &&
    directClaims !== undefined &&
    directClaims.length === 1 &&
    claimItemIdentity(directClaims[0]) === itemId

  const canOpenInNewWindow = !alreadySoleClaimOfOwnWindow
  const destinations: WindowMoveDestination[] = []
  const listedWindowKeys = new Set<string>()

  if (canOpenInNewWindow) {
    destinations.push({
      kind: 'new-window',
      label: NEW_WINDOW_LABEL,
      action: 'claim',
      target: 'new-window'
    })
  }

  if (directClaimWindowKey !== undefined && directClaimWindowKey !== MAIN_WINDOW_KEY) {
    const existingClaim = directClaims?.find((entry) => claimItemIdentity(entry) === itemId)
    if (existingClaim) {
      let postReleaseOwner = MAIN_WINDOW_KEY
      if (normalizedClaim.kind === 'workspace') {
        const released = releaseWindowClaims(
          state.currentWindowClaims(),
          directClaimWindowKey,
          existingClaim
        )
        const plan = state.planMutation(ports, released.windows)
        postReleaseOwner =
          plan.desired.get(
            workspaceIdentityOf(normalizedClaim.hostId, normalizedClaim.workspaceKey)
          ) ?? MAIN_WINDOW_KEY
      }

      if (postReleaseOwner === MAIN_WINDOW_KEY) {
        listedWindowKeys.add(MAIN_WINDOW_KEY)
        destinations.push({
          kind: 'main',
          windowKey: MAIN_WINDOW_KEY,
          label: MAIN_WINDOW_LABEL,
          action: 'release',
          releaseWindowKey: directClaimWindowKey
        })
      } else if (ports.windows.isLive(postReleaseOwner)) {
        const targetPrimary = state.claimsByWindow.get(postReleaseOwner)?.[0]
        const targetKind =
          targetPrimary?.kind === 'project' || targetPrimary?.kind === 'workspace'
            ? targetPrimary.kind
            : 'project'
        listedWindowKeys.add(postReleaseOwner)
        destinations.push({
          kind: targetKind,
          windowKey: postReleaseOwner,
          label: describeOwnedWindowTitle(state, ports, postReleaseOwner),
          action: 'release',
          releaseWindowKey: directClaimWindowKey
        })
      }
    }
  }

  for (const [windowKey, claims] of state.claimsByWindow) {
    if (
      windowKey === MAIN_WINDOW_KEY ||
      windowKey === currentOwnerWindowKey ||
      listedWindowKeys.has(windowKey) ||
      !ports.windows.isLive(windowKey)
    ) {
      continue
    }
    const primary = claims[0]
    if (!primary || (primary.kind !== 'project' && primary.kind !== 'workspace')) {
      continue
    }
    if (
      validateWindowClaimRequest(state.claimsByWindow, ports, normalizedClaim, { windowKey }).ok
    ) {
      listedWindowKeys.add(windowKey)
      destinations.push({
        kind: primary.kind,
        windowKey,
        label: describeOwnedWindowTitle(state, ports, windowKey),
        action: 'claim',
        target: { windowKey }
      })
    }
  }

  return {
    currentOwnerWindowKey,
    canOpenInNewWindow,
    destinations
  }
}
