import { releaseWindowClaims } from '../../../shared/window-ownership/window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  parseWindowClaim,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import type {
  WindowMoveDestination,
  WindowMoveDestinationsResult
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { describeOwnedWindowTitle, mainWindowLabelFor } from './window-ownership-listing'
import type { WindowOwnershipState } from './window-ownership-state'
import { validateWindowClaimRequest } from './window-ownership-validation'

/**
 * Compute accepted Move-to-Window destinations directly from O1's claim validator and ownership
 * resolution so menu entries can never drift from what the service accepts.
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

  // Stage 1 only accepts releasing a popped-out claim back to Main or to its enclosing project window;
  // existing secondary windows holding another item are refused by validateWindowClaimRequest.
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
        destinations.push({
          kind: 'main',
          windowKey: MAIN_WINDOW_KEY,
          label: mainWindowLabelFor(ports),
          action: 'release',
          releaseWindowKey: directClaimWindowKey
        })
      } else if (ports.windows.isLive(postReleaseOwner)) {
        const targetPrimary = state.claimsByWindow.get(postReleaseOwner)?.[0]
        if (
          targetPrimary?.kind === 'project' ||
          targetPrimary?.kind === 'bot' ||
          targetPrimary?.kind === 'workspace'
        ) {
          destinations.push({
            kind: targetPrimary.kind,
            windowKey: postReleaseOwner,
            label: describeOwnedWindowTitle(state, ports, postReleaseOwner),
            action: 'release',
            releaseWindowKey: directClaimWindowKey
          })
        }
      }
    }
  }

  return {
    currentOwnerWindowKey,
    canOpenInNewWindow,
    destinations
  }
}
