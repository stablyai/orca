import {
  buildLocalWorkspaceIdMigrationMap,
  localWorkspaceIdRemap,
  remappedItemHolders,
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
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { EMPTY_VIEW, type WindowOwnershipState } from './window-ownership-state'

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

/**
 * Remap local workspace and group claims, owner/split/PTY indexes, and active/saved views
 * synchronously after a local workspace key migration (such as upgrading a folder-scan group),
 * persisting updated payloads and notifying renderers before catalog refresh.
 */
export function runMigrateLocalWorktreeIds(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  migratedWorktreeIds: readonly (readonly [string, string])[] | undefined
): boolean {
  const oldToNew = buildLocalWorkspaceIdMigrationMap(migratedWorktreeIds)
  return (
    oldToNew.size > 0 &&
    runRemapWindowItems(state, ports, localWorkspaceIdRemap(oldToNew), [...oldToNew.entries()])
  )
}

function remappedIdentities(
  state: WindowOwnershipState,
  remap: WindowItemRemap
): Map<WorkspaceIdentity, WorkspaceIdentity> {
  const barrier = state.runtimeRehydration.snapshot()
  const known = new Set([
    ...state.applied.keys(),
    ...state.reservedOwners.keys(),
    ...state.appliedGroups.keys(),
    ...state.ptysByWorkspace.keys(),
    ...[...barrier.pendingByWindow.values()].flatMap((pending) => [...pending.keys()]),
    ...[...barrier.unhydratedByWindow.values()].flatMap((unhydrated) => [...unhydrated])
  ])
  const moved = new Map<WorkspaceIdentity, WorkspaceIdentity>()
  for (const identity of known) {
    const hostId = getExecutionHostIdFromWorktreeHostIdentity(identity)
    if (!hostId) {
      continue
    }
    const next = remap.workspace({ hostId, workspaceKey: getWorktreeIdFromHostIdentity(identity) })
    const nextIdentity = workspaceIdentityOf(next.hostId, next.workspaceKey)
    if (nextIdentity !== identity) {
      moved.set(identity, nextIdentity)
    }
  }
  return moved
}

/** Moves every window's items to where `remap` says they went, so each window keeps what it holds. */
export function runRemapWindowItems(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  remap: WindowItemRemap,
  migratedLocalWorktreeIds?: readonly (readonly [string, string])[]
): boolean {
  const identityOldToNew = remappedIdentities(state, remap)
  const holders = remappedItemHolders(state.currentWindowClaims(), remap)
  const affectedWindowKeys = new Set<string>()
  const changedWorkspaces = new Set<WorkspaceIdentity>()
  const staleItems = new Set<ClaimItemIdentity>()
  const staleGroups = new Map<WorkspaceIdentity, Map<string, string>>()
  let claimsChanged = false
  let viewsChanged = false
  const nextWindows: WindowClaims[] = []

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

  let restoredChanged = false
  for (const [windowKey, record] of state.restoredRecordsByKey) {
    const remapped = remapWindowPayload(
      record.payload,
      remap,
      (item) => holders.get(item) === windowKey
    )
    if (remapped.changed) {
      state.restoredRecordsByKey.set(windowKey, { ...record, payload: remapped.payload })
      restoredChanged = true
    }
  }

  // What a window holds only through a claim left behind stays with that claim.
  const movedOldToNew = new Map(
    [...identityOldToNew].filter(([oldWs]) => {
      const item = state.claimByWorkspace.get(oldWs)
      return !item || !staleItems.has(item)
    })
  )
  const remapOwners = (owners: Map<WorkspaceIdentity, string>) =>
    remapIdentityMapEntries(
      owners,
      movedOldToNew,
      (existing, incoming, ws) => {
        const holder = holders.get(workspaceClaimItem(ws))
        return holder === undefined || holder === incoming ? incoming : existing
      },
      changedWorkspaces
    )
  const appliedChanged = remapOwners(state.applied)
  const reservationsChanged = state.reservedOwners.size > 0 && remapOwners(state.reservedOwners)

  for (const [ws, groups] of staleGroups) {
    const applied = state.appliedGroups.get(ws)
    for (const groupId of groups.keys()) {
      applied?.delete(groupId)
    }
    if (applied?.size === 0) {
      state.appliedGroups.delete(ws)
    }
  }
  const groupsChanged = remapIdentityMapEntries(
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

  let ptysChanged = false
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
    ptysChanged = true
  }

  let rehydrationChanged = false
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
      rehydrationChanged = true
    }
  }
  for (const unhydrated of barrier.unhydratedByWindow.values()) {
    for (const [oldWs, newWs] of movedOldToNew) {
      if (unhydrated.delete(oldWs)) {
        unhydrated.add(newWs)
        rehydrationChanged = true
      }
    }
  }
  if (rehydrationChanged) {
    state.runtimeRehydration.restore(barrier)
  }

  if (
    !claimsChanged &&
    !viewsChanged &&
    !restoredChanged &&
    !appliedChanged &&
    !reservationsChanged &&
    !groupsChanged &&
    !ptysChanged &&
    !rehydrationChanged
  ) {
    return false
  }

  if (claimsChanged) {
    state.replaceClaimsTable(nextWindows)
  }

  const prevParents = new Map(state.parentWindowKeyByWindow)
  const roots = state.computeRootsForClaims(ports, state.currentWindowClaims())
  const parentChanged = state.syncParentWindowKeys(roots)
  if (parentChanged) {
    for (const windowKey of state.claimsByWindow.keys()) {
      if (prevParents.get(windowKey) !== state.parentWindowKeyByWindow.get(windowKey)) {
        affectedWindowKeys.add(windowKey)
      }
    }
  }

  if (!state.frozenForQuit) {
    for (const windowKey of affectedWindowKeys) {
      if (state.claimsByWindow.has(windowKey)) {
        state.persistWindowPayload(ports, windowKey, roots)
      }
    }
  }

  if (changedWorkspaces.size > 0) {
    ports.layout.publishOwnerChange([...changedWorkspaces])
  }

  if (claimsChanged || viewsChanged || appliedChanged || groupsChanged || parentChanged) {
    state.publishStateChanged(ports, migratedLocalWorktreeIds)
  }

  return true
}
