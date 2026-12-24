import {
  EMPTY_WORKSPACE_MEMBERSHIP_ROOTS,
  resolveWindowClaimMembershipRoots
} from '../../../shared/window-ownership/project-membership-roots'
import {
  hasMembershipClaim,
  claimItemIdentity,
  type ClaimItemIdentity,
  type WorkspaceIdentity,
  type WindowClaims,
  type WindowOwnershipView
} from '../../../shared/window-ownership/window-claims'
import { resolveWorkspaceOwners } from '../../../shared/window-ownership/window-owner-resolution'
import type { WindowMembershipInput } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

export function planWindowMembership(
  windows: readonly WindowClaims[],
  input: WindowMembershipInput,
  state: Pick<WindowOwnershipState, 'applied' | 'claimByWorkspace' | 'claimByItem'>
) {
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
  return { roots, desired, claimByWorkspace }
}

/** Merges a view patch; returns null when nothing changed. */
export function applyWindowViewPatch(
  current: WindowOwnershipView,
  patch: Partial<WindowOwnershipView>
): { next: WindowOwnershipView; workspaceChanged: boolean } | null {
  const split = patch.split ?? current.split
  const next: WindowOwnershipView = {
    activeWorkspace:
      patch.activeWorkspace !== undefined ? patch.activeWorkspace : current.activeWorkspace,
    activeRepoId: patch.activeRepoId !== undefined ? patch.activeRepoId : current.activeRepoId,
    ...(split ? { split } : {})
  }
  const workspaceChanged =
    next.activeWorkspace?.hostId !== current.activeWorkspace?.hostId ||
    next.activeWorkspace?.workspaceKey !== current.activeWorkspace?.workspaceKey
  if (
    !workspaceChanged &&
    next.activeRepoId === current.activeRepoId &&
    next.split?.activeGroupId === current.split?.activeGroupId
  ) {
    return null
  }
  return { next, workspaceChanged }
}
