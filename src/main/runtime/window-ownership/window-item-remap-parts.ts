import {
  remapWindowPayload,
  type WindowItemRemap
} from '#shared/window-ownership/window-claim-workspace-migration'
import {
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  claimItemIdentity,
  workspaceClaimItem,
  workspaceIdentityOf,
  type ClaimItemIdentity,
  type WindowClaims,
  type WorkspaceIdentity
} from '#shared/window-ownership/window-claims'
import { getExecutionHostIdFromWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { EMPTY_VIEW, type WindowOwnershipState } from './window-ownership-state'

type ItemHolders = ReadonlyMap<ClaimItemIdentity, string>
type MovedIdentities = ReadonlyMap<WorkspaceIdentity, WorkspaceIdentity>
type StaleGroups = ReadonlyMap<WorkspaceIdentity, Map<string, string>>

/** Moves each window's current view; the caller installs the returned claims, `nextWindows`. */
export function remapClaimsAndViews(
  state: WindowOwnershipState,
  remap: WindowItemRemap,
  holders: ItemHolders
) {
  const nextWindows: WindowClaims[] = []
  const affectedWindowKeys = new Set<string>()
  const staleItems = new Set<ClaimItemIdentity>()
  const staleGroups = new Map<WorkspaceIdentity, Map<string, string>>()
  let claimsChanged = false
  let viewsChanged = false
  for (const [windowKey, claims] of state.claimsByWindow) {
    const view = state.viewsByWindow.get(windowKey) ?? EMPTY_VIEW
    const remapped = remapWindowPayload(
      { v: WINDOW_OWNERSHIP_PAYLOAD_VERSION, claims, view },
      remap,
      (item) => holders.get(item) === windowKey
    )
    for (const claim of remapped.stale) {
      staleItems.add(claimItemIdentity(claim))
      if (claim.kind === 'group') {
        const ws = workspaceIdentityOf(claim.hostId, claim.workspaceKey)
        staleGroups.set(ws, (staleGroups.get(ws) ?? new Map()).set(claim.groupId, windowKey))
      }
    }
    if (remapped.claims !== claims) {
      claimsChanged = true
      affectedWindowKeys.add(windowKey)
    }
    if (remapped.payload.view !== view) {
      state.viewsByWindow.set(windowKey, remapped.payload.view)
      affectedWindowKeys.add(windowKey)
      viewsChanged = true
    }
    nextWindows.push({ windowKey, claims: remapped.claims })
  }
  return { nextWindows, affectedWindowKeys, staleItems, staleGroups, claimsChanged, viewsChanged }
}

export function remapRestoredRecords(
  state: WindowOwnershipState,
  remap: WindowItemRemap,
  holders: ItemHolders
): boolean {
  let changed = false
  for (const [windowKey, record] of state.restoredRecordsByKey) {
    const remapped = remapWindowPayload(
      record.payload,
      remap,
      (item) => holders.get(item) === windowKey
    )
    if (remapped.changed) {
      state.restoredRecordsByKey.set(windowKey, { ...record, payload: remapped.payload })
      changed = true
    }
  }
  return changed
}

/** Moves the window that owns each workspace. Where two meet, the incoming one wins unless another window holds the claim. */
export function remapWorkspaceOwners(
  owners: Map<WorkspaceIdentity, string>,
  movedOldToNew: MovedIdentities,
  holders: ItemHolders,
  changedWorkspaces: Set<WorkspaceIdentity>
): boolean {
  return remapIdentityMapEntries(
    owners,
    movedOldToNew,
    (existing, incoming, ws) => {
      const holder = holders.get(workspaceClaimItem(ws))
      return holder === undefined || holder === incoming ? incoming : existing
    },
    changedWorkspaces
  )
}

export function remapGroupOwners(
  state: WindowOwnershipState,
  identityOldToNew: MovedIdentities,
  staleGroups: StaleGroups,
  changedWorkspaces: Set<WorkspaceIdentity>
): boolean {
  for (const [ws, groups] of staleGroups) {
    const applied = state.appliedGroups.get(ws)
    for (const groupId of groups.keys()) {
      applied?.delete(groupId)
    }
    if (applied?.size === 0) {
      state.appliedGroups.delete(ws)
    }
  }
  const changed = remapIdentityMapEntries(
    state.appliedGroups,
    identityOldToNew,
    (existing, incoming) => {
      for (const [groupId, owner] of incoming) {
        if (!existing.has(groupId)) {
          existing.set(groupId, owner)
        }
      }
      return existing
    },
    changedWorkspaces
  )
  // Kept under the old workspace, whose missing layout then closes such a tab window.
  for (const [ws, groups] of staleGroups) {
    state.appliedGroups.set(ws, groups)
  }
  for (const [oldWs, newWs] of identityOldToNew) {
    if (
      state.appliedGroups.has(newWs) &&
      getExecutionHostIdFromWorktreeHostIdentity(oldWs) !==
        getExecutionHostIdFromWorktreeHostIdentity(newWs)
    ) {
      state.awaitingHostLayout.add(newWs)
    }
  }
  return changed
}

export function remapPtyWorkspaces(
  state: WindowOwnershipState,
  movedOldToNew: MovedIdentities
): boolean {
  let changed = false
  for (const [oldWs, newWs] of movedOldToNew) {
    const ptyIds = state.ptysByWorkspace.get(oldWs)
    if (!ptyIds) {
      continue
    }
    state.ptysByWorkspace.delete(oldWs)
    let dest = state.ptysByWorkspace.get(newWs)
    if (!dest) {
      dest = new Set()
      state.ptysByWorkspace.set(newWs, dest)
    }
    for (const ptyId of ptyIds) {
      dest.add(ptyId)
      state.workspaceByPty.set(ptyId, newWs)
    }
    changed = true
  }
  return changed
}

/** Moves the workspaces each window must re-read before it may save them. */
export function remapRehydrationWaits(
  state: WindowOwnershipState,
  movedOldToNew: MovedIdentities
): boolean {
  let changed = false
  const barrier = state.runtimeRehydration.snapshot()
  for (const pending of barrier.pendingByWindow.values()) {
    for (const [oldWs, newWs] of movedOldToNew) {
      const expiresAt = pending.get(oldWs)
      if (expiresAt === undefined) {
        continue
      }
      pending.delete(oldWs)
      const existing = pending.get(newWs)
      pending.set(newWs, existing !== undefined ? Math.max(existing, expiresAt) : expiresAt)
      changed = true
    }
  }
  for (const unhydrated of barrier.unhydratedByWindow.values()) {
    for (const [oldWs, newWs] of movedOldToNew) {
      if (unhydrated.delete(oldWs)) {
        unhydrated.add(newWs)
        changed = true
      }
    }
  }
  if (changed) {
    state.runtimeRehydration.restore(barrier)
  }
  return changed
}

function remapIdentityMapEntries<V>(
  map: Map<WorkspaceIdentity, V>,
  identityOldToNew: ReadonlyMap<WorkspaceIdentity, WorkspaceIdentity>,
  merge: (existing: V, incoming: V, newWs: WorkspaceIdentity) => V,
  changedWorkspaces: Set<WorkspaceIdentity>
): boolean {
  let changed = false
  for (const [oldWs, newWs] of identityOldToNew) {
    const value = map.get(oldWs)
    if (value === undefined) {
      continue
    }
    map.delete(oldWs)
    const existing = map.get(newWs)
    map.set(newWs, existing !== undefined ? merge(existing, value, newWs) : value)
    changedWorkspaces.add(oldWs)
    changedWorkspaces.add(newWs)
    changed = true
  }
  return changed
}
