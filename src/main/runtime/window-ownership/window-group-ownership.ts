import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaims,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceWindowShare } from '../../../shared/window-ownership/window-group-share'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import type { WindowOwnershipState } from './window-ownership-state'

export type WorkspaceLayoutReader = (ws: WorkspaceIdentity) => WorkspaceLayout | undefined

export function ownerOfWorkspace(state: WindowOwnershipState, ws: WorkspaceIdentity): string {
  return state.applied.get(ws) ?? MAIN_WINDOW_KEY
}

/** A group claim wins over the workspace's owner (N4), and does not follow it (N5). */
export function ownerOfGroup(
  state: WindowOwnershipState,
  ws: WorkspaceIdentity,
  groupId: string | undefined
): string {
  const claimed = groupId === undefined ? undefined : state.appliedGroups.get(ws)?.get(groupId)
  return claimed ?? ownerOfWorkspace(state, ws)
}

export function groupOfTab(layout: WorkspaceLayout | undefined, tabId: string): string | undefined {
  return layout?.groups.find((group) => group.tabOrder.includes(tabId))?.id
}

/** Only a split workspace reads its layout; every other lookup is one Map.get. */
export function ownerOfTab(
  state: WindowOwnershipState,
  read: WorkspaceLayoutReader,
  ws: WorkspaceIdentity,
  tabId: string | undefined
): string {
  if (tabId === undefined || !state.appliedGroups.has(ws)) {
    return ownerOfWorkspace(state, ws)
  }
  return ownerOfGroup(state, ws, groupOfTab(read(ws), tabId))
}

export function shareOf(
  state: WindowOwnershipState,
  read: WorkspaceLayoutReader,
  windowKey: string,
  ws: WorkspaceIdentity
): WorkspaceWindowShare {
  const claimed = state.appliedGroups.get(ws)
  const owner = ownerOfWorkspace(state, ws)
  if (!claimed) {
    return owner === windowKey ? 'all' : 'none'
  }
  if (owner === windowKey) {
    const unclaimed = new Set<string>()
    for (const group of read(ws)?.groups ?? []) {
      if (!claimed.has(group.id)) {
        unclaimed.add(group.id)
      }
    }
    return unclaimed
  }
  const held = new Set<string>()
  for (const [groupId, holder] of claimed) {
    if (holder === windowKey) {
      held.add(groupId)
    }
  }
  return held.size > 0 ? held : 'none'
}

/** Group owners from the committed claims table: one entry per group claim (S3: tab windows only). */
export function groupOwnersOfClaims(
  windows: readonly WindowClaims[]
): Map<WorkspaceIdentity, Map<string, string>> {
  const owners = new Map<WorkspaceIdentity, Map<string, string>>()
  for (const entry of windows) {
    if (entry.windowKey === MAIN_WINDOW_KEY) {
      continue
    }
    for (const claim of entry.claims) {
      if (claim.kind !== 'group') {
        continue
      }
      const ws = workspaceIdentityOf(claim.hostId, claim.workspaceKey)
      let groups = owners.get(ws)
      if (!groups) {
        groups = new Map()
        owners.set(ws, groups)
      }
      if (!groups.has(claim.groupId)) {
        groups.set(claim.groupId, entry.windowKey)
      }
    }
  }
  return owners
}

/** Workspaces whose group owners differ between two tables. */
export function workspacesWithGroupChanges(
  before: ReadonlyMap<WorkspaceIdentity, ReadonlyMap<string, string>>,
  after: ReadonlyMap<WorkspaceIdentity, ReadonlyMap<string, string>>
): WorkspaceIdentity[] {
  const changed: WorkspaceIdentity[] = []
  for (const ws of new Set([...before.keys(), ...after.keys()])) {
    const left = before.get(ws)
    const right = after.get(ws)
    if (!left || !right || left.size !== right.size) {
      changed.push(ws)
      continue
    }
    for (const [groupId, windowKey] of left) {
      if (right.get(groupId) !== windowKey) {
        changed.push(ws)
        break
      }
    }
  }
  return changed
}

/** The PTYs of `workspaces` whose holder should change now; resolves layout only for split workspaces. */
export function ptyHolderMoves(
  state: WindowOwnershipState,
  read: WorkspaceLayoutReader,
  workspaces: Iterable<WorkspaceIdentity>
): { ptyId: string; from: string; to: string }[] {
  const moves: { ptyId: string; from: string; to: string }[] = []
  for (const ws of workspaces) {
    const ptyIds = state.ptysByWorkspace.get(ws)
    if (!ptyIds) {
      continue
    }
    const layout = state.appliedGroups.has(ws) ? read(ws) : undefined
    for (const ptyId of ptyIds) {
      const tabId = state.tabByPty.get(ptyId)
      const to =
        layout && tabId !== undefined
          ? ownerOfGroup(state, ws, groupOfTab(layout, tabId))
          : ownerOfWorkspace(state, ws)
      const from = state.holderByPty.get(ptyId) ?? ownerOfWorkspace(state, ws)
      if (from !== to) {
        moves.push({ ptyId, from, to })
      }
    }
  }
  return moves
}

/** True when a workspace move must leave this PTY in a tab window (N5). */
export function isPtyInClaimedGroup(
  state: WindowOwnershipState,
  read: WorkspaceLayoutReader,
  ws: WorkspaceIdentity,
  ptyId: string
): boolean {
  const claimed = state.appliedGroups.get(ws)
  if (!claimed) {
    return false
  }
  const tabId = state.tabByPty.get(ptyId)
  const groupId = tabId === undefined ? undefined : groupOfTab(read(ws), tabId)
  return groupId !== undefined && claimed.has(groupId)
}
