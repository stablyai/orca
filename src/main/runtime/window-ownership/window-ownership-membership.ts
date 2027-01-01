import { lineageStoreKeyOfRow } from '#shared/worktree/lineage/cross-store-lineage-resolution'
import { workspaceKeyOfRow } from '#shared/worktree/lineage/lineage-row-identity'
import { getProjectedWorktreeLineage } from '#shared/worktree/lineage/workspace-lineage-graph'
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
  const { rows, removed } = withServerProjectRows(windows, catalog, state.applied)
  const input = { ...catalog, rows }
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
  const resolvedReservations: WorkspaceIdentity[] = []
  if (state.reservedOwners.size) {
    const seen = new Set(
      Array.from(catalog.rows, (row) => workspaceIdentityOf(row.hostId ?? 'local', row.id))
    )
    const known = (ws: WorkspaceIdentity) => seen.has(ws) || catalog.isListed?.(ws)
    // Only an incomplete ancestor path can still lead to an offline claim.
    const missingAncestor = (ws: WorkspaceIdentity): boolean => {
      const root = roots.rootRowByIdentity?.get(ws)
      if (!root) {
        return false
      }
      const lineage = getProjectedWorktreeLineage(root, catalog.lineageById ?? {})
      if (
        lineage &&
        !known(workspaceIdentityOf(root.hostId ?? 'local', lineage.parentWorktreeId))
      ) {
        return true
      }
      const store = lineageStoreKeyOfRow(root)
      return Boolean(
        catalog.folderRecordOf?.(root) ||
        (store !== undefined &&
          catalog.crossStoreLineage?.get(store)?.crossStoreLineageByChildKey?.[
            workspaceKeyOfRow(root)
          ])
      )
    }
    // Direct claims already own their workspace without a row. A reserve would outlive a release.
    const direct = new Set<WorkspaceIdentity>()
    const unresolvedByWindow = new Map<string, boolean>()
    for (const { windowKey, claims } of windows) {
      if (!claims.length) {
        continue
      }
      let unresolved = false
      for (const claim of claims) {
        if (claim.kind !== 'workspace' && claim.kind !== 'bot') {
          continue
        }
        const ws = workspaceIdentityOf(
          claim.hostId,
          claim.kind === 'bot' ? claim.homeWorkspaceKey : claim.workspaceKey
        )
        direct.add(ws)
        unresolved ||= !known(ws)
      }
      unresolvedByWindow.set(windowKey, unresolved)
    }
    for (const [ws, key] of state.reservedOwners) {
      const unresolved = unresolvedByWindow.get(key)
      if (
        desired.has(ws) ||
        direct.has(ws) ||
        unresolved === undefined ||
        (known(ws) && !(unresolved && missingAncestor(ws)))
      ) {
        resolvedReservations.push(ws)
      } else {
        desired.set(ws, key)
      }
    }
  }
  return {
    roots,
    desired,
    claimByWorkspace,
    resolvedReservations,
    removed,
    initialRowsAvailable: catalog.initialRowsAvailable
  }
}
