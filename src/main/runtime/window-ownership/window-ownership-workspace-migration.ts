import {
  buildLocalWorkspaceIdMigrationMap,
  localWorkspaceIdRemap,
  remappedItemHolders,
  type WindowItemRemap
} from '#shared/window-ownership/window-claim-workspace-migration'
import { workspaceIdentityOf, type WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import {
  remapClaimsAndViews,
  remapGroupOwners,
  remapPtyWorkspaces,
  remapRehydrationWaits,
  remapRestoredRecords,
  remapWorkspaceOwners
} from './window-item-remap-parts'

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
  const changedWorkspaces = new Set<WorkspaceIdentity>()

  const { nextWindows, affectedWindowKeys, staleItems, staleGroups, claimsChanged, viewsChanged } =
    remapClaimsAndViews(state, remap, holders)
  const restoredChanged = remapRestoredRecords(state, remap, holders)

  // What a window holds only through a claim left behind stays with that claim.
  const movedOldToNew = new Map(
    [...identityOldToNew].filter(([oldWs]) => {
      const item = state.claimByWorkspace.get(oldWs)
      return !item || !staleItems.has(item)
    })
  )
  const appliedChanged = remapWorkspaceOwners(
    state.applied,
    movedOldToNew,
    holders,
    changedWorkspaces
  )
  const reservationsChanged =
    state.reservedOwners.size > 0 &&
    remapWorkspaceOwners(state.reservedOwners, movedOldToNew, holders, changedWorkspaces)
  const groupsChanged = remapGroupOwners(state, identityOldToNew, staleGroups, changedWorkspaces)
  const ptysChanged = remapPtyWorkspaces(state, movedOldToNew)
  const rehydrationChanged = remapRehydrationWaits(state, movedOldToNew)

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
