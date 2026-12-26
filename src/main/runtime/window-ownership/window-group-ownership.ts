// Main's group level beside the workspace level: who draws each tab of a split workspace, and whose PTYs follow.

import { ownerWindowOf } from './moved-folder-window-owner'
import { isStructuredAgentSessionHostTabId } from '../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import {
  filterWindowClaims,
  type WindowClaimMutationResult
} from '../../../shared/window-ownership/window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaims,
  type WorkspaceIdentity,
  type WorkspaceSplitWindow
} from '../../../shared/window-ownership/window-claims'
import {
  ownerOfGroup,
  workspaceShareOf,
  type OwnershipLevels,
  type WorkspaceShare
} from '../../../shared/window-ownership/window-group-claims'
import { leafIdsOf } from '../../../shared/workspace-layout/commands/workspace-layout-command-steps'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import { groupOfTab } from '../../../shared/workspace-layout/client-views/workspace-layout-cross-owner-moves'
import type { PoppedOutGroupFold } from '../../../shared/workspace-layout/client-views/fold-popped-out-groups'

export { groupOfTab }
import type { WindowOwnershipState } from './window-ownership-state'

export type WorkspaceLayoutReader = (ws: WorkspaceIdentity) => WorkspaceLayout | undefined

export function ownershipLevelsOf(state: WindowOwnershipState): OwnershipLevels {
  return { workspaces: state.applied, groups: state.appliedGroups }
}

/** A PTY's tab as the layout binds it now (panes move between tabs), else as it was bound. */
export function ptyTabResolver(
  state: WindowOwnershipState,
  layout: WorkspaceLayout | undefined
): (ptyId: string) => string | undefined {
  let byPty: Map<string, string> | undefined
  return (ptyId) => {
    if (layout && !byPty) {
      byPty = new Map()
      for (const tab of layout.tabs) {
        if (tab.kind === 'terminal') {
          for (const leafId of leafIdsOf(tab)) {
            const bound = layout.leaves?.[leafId]?.ptyId
            if (bound) {
              byPty.set(bound, tab.id)
            }
          }
        }
      }
    }
    return byPty?.get(ptyId) ?? state.tabByPty.get(ptyId)
  }
}

/** Only a split workspace reads its layout; every other lookup is one Map.get. */
export function ownerOfTab(
  state: WindowOwnershipState,
  read: WorkspaceLayoutReader,
  ws: WorkspaceIdentity,
  tabId: string | undefined
): string {
  const owner = ownerWindowOf(state.applied, ws)
  if (tabId === undefined || !state.appliedGroups.has(ws)) {
    return owner
  }
  const layout = read(ws)
  let groupId = groupOfTab(layout, tabId)
  if (groupId === undefined && layout && isStructuredAgentSessionHostTabId(tabId)) {
    const sid = tabId.slice('agent-session:'.length)
    const chat = layout.tabs.find((t) => t.kind === 'agent-session' && t.entityId === sid)
    groupId = chat ? groupOfTab(layout, chat.id) : undefined
  }
  return groupId === undefined ? owner : ownerOfGroup(ownershipLevelsOf(state), ws, groupId)
}

export function windowsDrawing(state: WindowOwnershipState, ws: WorkspaceIdentity): string[] {
  const owner = state.applied.get(ws) ?? MAIN_WINDOW_KEY
  return [...new Set([owner, ...(state.appliedGroups.get(ws)?.values() ?? [])])]
}

export function shareOf(
  state: WindowOwnershipState,
  read: WorkspaceLayoutReader,
  windowKey: string,
  ws: WorkspaceIdentity
): WorkspaceShare {
  if (!state.appliedGroups.has(ws)) {
    return { kind: ownerWindowOf(state.applied, ws) === windowKey ? 'all' : 'none' }
  }
  const groupIds = read(ws)?.groups.map((group) => group.id) ?? []
  return workspaceShareOf(ownershipLevelsOf(state), windowKey, ws, groupIds)
}

/** Lone popped-out group claims carrying `returnTo` (matching S8 `moveBackCommand`). */
export function poppedOutGroupFoldsOf(
  state: WindowOwnershipState,
  ws: WorkspaceIdentity
): PoppedOutGroupFold[] {
  const applied = state.appliedGroups.get(ws)
  if (!applied?.size) {
    return []
  }
  const folds: PoppedOutGroupFold[] = []
  for (const [windowKey, claims] of state.claimsByWindow) {
    if (claims.length !== 1) {
      continue
    }
    const claim = claims[0]
    if (
      claim.kind === 'group' &&
      claim.returnTo !== undefined &&
      workspaceIdentityOf(claim.hostId, claim.workspaceKey) === ws &&
      applied.get(claim.groupId) === windowKey
    ) {
      folds.push({ groupId: claim.groupId, returnTo: claim.returnTo })
    }
  }
  return folds
}

/**
 * Group owners of the claims table. Unlike the pure desired-owner rule, an empty group stays claimed:
 * only `createEmptyGroup` makes one (a tab window's pending drop target), and a group emptied by a move
 * or close leaves the layout, which `pruneMissingGroupClaims` drops.
 */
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

/** Drop claims on groups a read layout no longer has; a tab window left with none closes. */
export function pruneMissingGroupClaims(
  windows: readonly WindowClaims[],
  layouts: ReadonlyMap<WorkspaceIdentity, Pick<WorkspaceLayout, 'groups'>>
): WindowClaimMutationResult {
  return filterWindowClaims(windows, (claim) => {
    if (claim.kind !== 'group') {
      return false
    }
    const layout = layouts.get(workspaceIdentityOf(claim.hostId, claim.workspaceKey))
    return layout !== undefined && !layout.groups.some((group) => group.id === claim.groupId)
  })
}

const skippedGroupReconcile = new WeakMap<WindowOwnershipState, Set<WorkspaceIdentity>>()

export function consumeSkippedGroupReconcile(
  state: WindowOwnershipState,
  ws: WorkspaceIdentity
): boolean {
  return skippedGroupReconcile.get(state)?.delete(ws) ?? false
}

/** Split workspaces' layouts, skipping any mid-transfer (its steps briefly leave groups in between). */
export function settledGroupLayouts(
  state: WindowOwnershipState,
  hasLayoutPartition: (ws: WorkspaceIdentity) => boolean | undefined
): Map<WorkspaceIdentity, Pick<WorkspaceLayout, 'groups'>> {
  const layouts = new Map<WorkspaceIdentity, Pick<WorkspaceLayout, 'groups'>>()
  for (const ws of state.appliedGroups.keys()) {
    if (state.isTransferring(ws)) {
      let skipped = skippedGroupReconcile.get(state)
      if (!skipped) {
        skipped = new Set()
        skippedGroupReconcile.set(state, skipped)
      }
      skipped.add(ws)
      continue
    }
    const layout = state.readWorkspace(ws)
    if (layout) {
      state.awaitingHostLayout.delete(ws)
      layouts.set(ws, layout)
    } else if (!state.awaitingHostLayout.has(ws) && hasLayoutPartition(ws)) {
      // A workspace gone from a loaded layout has no groups, so its claims drop.
      layouts.set(ws, { groups: [] })
    }
  }
  return layouts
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
    const owner = state.applied.get(ws) ?? MAIN_WINDOW_KEY
    const layout = state.appliedGroups.has(ws) ? read(ws) : undefined
    const levels = ownershipLevelsOf(state)
    const tabOf = ptyTabResolver(state, layout)
    for (const ptyId of ptyIds) {
      const tabId = tabOf(ptyId)
      const groupId = layout && tabId !== undefined ? groupOfTab(layout, tabId) : undefined
      const to = groupId === undefined ? owner : ownerOfGroup(levels, ws, groupId)
      const from = state.holderByPty.get(ptyId) ?? owner
      if (from !== to) {
        moves.push({ ptyId, from, to })
      }
    }
  }
  return moves
}

/** The PTYs a workspace move must leave in their tab windows; empty unless the workspace is split. */
export function ptysInClaimedGroups(
  state: WindowOwnershipState,
  read: WorkspaceLayoutReader,
  ws: WorkspaceIdentity
): Set<string> {
  const kept = new Set<string>()
  const claimed = state.appliedGroups.get(ws)
  if (!claimed) {
    return kept
  }
  const layout = read(ws)
  const tabOf = ptyTabResolver(state, layout)
  for (const ptyId of state.ptysByWorkspace.get(ws) ?? []) {
    const tabId = tabOf(ptyId)
    const groupId = tabId === undefined ? undefined : groupOfTab(layout, tabId)
    if (groupId !== undefined && claimed.has(groupId)) {
      kept.add(ptyId)
    }
  }
  return kept
}

/** Each split workspace's claimed tabs per tab window, for every window's strip chip. */
export function splitByWorkspaceOf(
  state: WindowOwnershipState,
  read: WorkspaceLayoutReader
): Record<string, WorkspaceSplitWindow[]> {
  const split: Record<string, WorkspaceSplitWindow[]> = {}
  for (const [ws, groups] of state.appliedGroups) {
    const layout = read(ws)
    const tabById = layout ? new Map(layout.tabs.map((tab) => [tab.id, tab])) : null
    const browserTabById = layout?.browserTabs
      ? new Map(layout.browserTabs.map((tab) => [tab.id, tab]))
      : null
    const byWindow = new Map<
      string,
      { tabIds: string[]; agentSessionIds: string[]; browserPageIds: string[] }
    >()
    for (const [groupId, windowKey] of groups) {
      const tabIds = layout?.groups.find((group) => group.id === groupId)?.tabOrder ?? []
      let bucket = byWindow.get(windowKey)
      if (!bucket) {
        bucket = { tabIds: [], agentSessionIds: [], browserPageIds: [] }
        byWindow.set(windowKey, bucket)
      }
      for (const tabId of tabIds) {
        bucket.tabIds.push(tabId)
        const tab = tabById?.get(tabId)
        if (tab?.kind === 'agent-session' && tab.entityId) {
          bucket.agentSessionIds.push(tab.entityId)
        }
        const browserTab = tab?.entityId ? browserTabById?.get(tab.entityId) : undefined
        if (browserTab) {
          bucket.browserPageIds.push(browserTab.id)
          for (const pageId of browserTab.pageIds ?? []) {
            if (pageId !== browserTab.id) {
              bucket.browserPageIds.push(pageId)
            }
          }
        }
      }
    }
    const mayHaveRoom = !layout || layout.tabs.some((tab) => tab.kind === 'room')
    split[ws] = [...byWindow].map(([windowKey, { tabIds, agentSessionIds, browserPageIds }]) => ({
      windowKey,
      tabIds,
      ...(agentSessionIds.length > 0 ? { agentSessionIds } : {}),
      ...(browserPageIds.length > 0 ? { browserPageIds } : {}),
      ...(mayHaveRoom ? { mayHaveRoom } : {})
    }))
  }
  return split
}
