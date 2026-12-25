import {
  buildLocalWorkspaceIdMigrationMap,
  localWorkspaceIdRemap,
  remapWindowClaims,
  remapWindowPayload,
  remapWindowView,
  type WindowItemRemap
} from '../../../shared/window-ownership/window-claim-workspace-migration'
import {
  workspaceIdentityOf,
  type WindowClaims,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../shared/worktree/host-qualified-identity'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

function remapIdentityMapEntries<V>(
  map: Map<WorkspaceIdentity, V>,
  identityOldToNew: ReadonlyMap<WorkspaceIdentity, WorkspaceIdentity>,
  merge: (existing: V, incoming: V) => V,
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
    map.set(newWs, existing !== undefined ? merge(existing, value) : value)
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
  const affectedWindowKeys = new Set<string>()
  const changedWorkspaces = new Set<WorkspaceIdentity>()
  let claimsChanged = false
  const nextWindows: WindowClaims[] = []

  for (const [windowKey, claims] of state.claimsByWindow) {
    const remapped = remapWindowClaims(claims, remap)
    if (remapped.changed) {
      claimsChanged = true
      affectedWindowKeys.add(windowKey)
    }
    nextWindows.push({ windowKey, claims: remapped.claims })
  }

  let viewsChanged = false
  for (const [windowKey, view] of state.viewsByWindow) {
    const nextView = remapWindowView(view, remap)
    if (nextView !== view) {
      state.viewsByWindow.set(windowKey, nextView)
      affectedWindowKeys.add(windowKey)
      viewsChanged = true
    }
  }

  let restoredChanged = false
  for (const [windowKey, record] of state.restoredRecordsByKey) {
    const remapped = remapWindowPayload(record.payload, remap)
    if (remapped.changed) {
      state.restoredRecordsByKey.set(windowKey, { ...record, payload: remapped.payload })
      restoredChanged = true
    }
  }

  const appliedChanged = remapIdentityMapEntries(
    state.applied,
    identityOldToNew,
    (_existing, incoming) => incoming,
    changedWorkspaces
  )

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
  for (const [oldWs, newWs] of identityOldToNew) {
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
    for (const [oldWs, newWs] of identityOldToNew) {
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
    for (const [oldWs, newWs] of identityOldToNew) {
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
