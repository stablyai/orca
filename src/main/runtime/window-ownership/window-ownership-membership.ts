import {
  EMPTY_WORKSPACE_MEMBERSHIP_ROOTS,
  resolveWindowClaimMembershipRoots
} from '../../../shared/window-ownership/project-membership-roots'
import {
  hasMembershipClaim,
  workspaceIdentityOf,
  claimItemIdentity,
  type ClaimItemIdentity,
  type WorkspaceIdentity,
  type WindowClaims
} from '../../../shared/window-ownership/window-claims'
import { resolveWorkspaceOwners } from '../../../shared/window-ownership/window-owner-resolution'
import { withServerProjectRows } from './server-project-rows'
import type { WindowMembershipInput } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

export function planWindowMembership(
  windows: readonly WindowClaims[],
  catalog: WindowMembershipInput,
  state: Pick<
    WindowOwnershipState,
    'applied' | 'reservedOwners' | 'claimByWorkspace' | 'claimByItem'
  >
) {
  const input = { ...catalog, rows: withServerProjectRows(windows, catalog, state.applied) }
  const roots = hasMembershipClaim(windows)
    ? resolveWindowClaimMembershipRoots(input, windows)
    : EMPTY_WORKSPACE_MEMBERSHIP_ROOTS
  const ownerByClaim = new Map<ClaimItemIdentity, string>()
  const claimByWorkspace = resolveWorkspaceOwners(
    windows,
    input.rows,
    roots,
    (windowKey, claim) => {
      const item = claimItemIdentity(claim)
      ownerByClaim.set(item, windowKey)
      return item
    }
  )
  // During a rescan an existing child follows its last known claim, even if its window splits.
  for (const identity of input.unavailableWorktrees ?? []) {
    if (claimByWorkspace.has(identity)) {
      continue
    }
    const previous = state.applied.get(identity)
    const item = state.claimByWorkspace.get(identity)
    if (item && ownerByClaim.has(item) && previous && state.claimByItem.get(item) === previous) {
      claimByWorkspace.set(identity, item)
    }
  }
  const desired = new Map<WorkspaceIdentity, string>()
  for (const [identity, item] of claimByWorkspace) {
    const key = ownerByClaim.get(item)
    if (key) {
      desired.set(identity, key)
    }
  }
  if (state.reservedOwners.size) {
    const seen = new Set(
      Array.from(catalog.rows, (row) => workspaceIdentityOf(row.hostId ?? 'local', row.id))
    )
    const known = (ws: WorkspaceIdentity) => seen.has(ws) || catalog.isListed?.(ws)
    const unresolvedByWindow = new Map(
      windows
        .filter((w) => w.claims.length)
        .map((w) => [
          w.windowKey,
          w.claims.some((claim) => {
            if (claim.kind !== 'workspace' && claim.kind !== 'bot') {
              return false
            }
            return !known(
              workspaceIdentityOf(
                claim.hostId,
                claim.kind === 'bot' ? claim.homeWorkspaceKey : claim.workspaceKey
              )
            )
          })
        ])
    )
    for (const [ws, key] of state.reservedOwners) {
      if (!unresolvedByWindow.has(key) || (!unresolvedByWindow.get(key) && known(ws))) {
        state.reservedOwners.delete(ws)
      } else if (!desired.has(ws)) {
        desired.set(ws, key)
      }
    }
  }
  return { roots, desired, claimByWorkspace }
}
