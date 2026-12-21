import {
  EMPTY_WORKSPACE_MEMBERSHIP_ROOTS,
  resolveWindowClaimMembershipRoots
} from '../../../shared/window-ownership/project-membership-roots'
import {
  claimItemIdentity,
  hasMembershipClaim,
  isFloatingTerminalWindowClaim,
  type ClaimItemIdentity,
  type WindowClaim,
  type WindowClaims
} from '../../../shared/window-ownership/window-claims'
import { desiredOwners } from '../../../shared/window-ownership/window-owner-resolution'
import type { WindowMembershipInput } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

function continuingWindowTargets(
  windows: readonly WindowClaims[],
  previous: ReadonlyMap<string, readonly WindowClaim[]>
): Map<string, string> {
  const ownerByClaim = new Map<ClaimItemIdentity, string>()
  for (const { windowKey, claims } of windows) {
    for (const claim of claims) {
      ownerByClaim.set(claimItemIdentity(claim), windowKey)
    }
  }

  const targets = new Map<string, string>()
  for (const [key, claims] of previous) {
    const primary = claims[0]
    if (!primary || primary.kind === 'group') {
      continue
    }
    const owner = ownerByClaim.get(claimItemIdentity(primary))
    // Without lineage we cannot tell which parent a child follows after a split.
    if (
      owner &&
      claims.every(
        (claim) =>
          isFloatingTerminalWindowClaim(claim) ||
          ownerByClaim.get(claimItemIdentity(claim)) === owner
      )
    ) {
      targets.set(key, owner)
    }
  }
  return targets
}

export function planWindowMembership(
  windows: readonly WindowClaims[],
  input: WindowMembershipInput,
  state: Pick<WindowOwnershipState, 'applied' | 'claimsByWindow'>
) {
  const roots = hasMembershipClaim(windows)
    ? resolveWindowClaimMembershipRoots(input, windows)
    : EMPTY_WORKSPACE_MEMBERSHIP_ROOTS
  const desired = desiredOwners(windows, input.rows, roots)
  if (input.unavailableWorktrees?.size) {
    const targetByPreviousWindow = continuingWindowTargets(windows, state.claimsByWindow)
    for (const identity of input.unavailableWorktrees) {
      const previous = state.applied.get(identity)
      const target = previous && targetByPreviousWindow.get(previous)
      if (target && !desired.has(identity)) {
        desired.set(identity, target)
      }
    }
  }
  return { roots, desired }
}
