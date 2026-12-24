// Transient content-tab pruning and orphan-browser group re-resolution for the runtime layout overlay.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import { normalizeLegacyChatGroupReferences } from '../../../../shared/workspace-layout/persistence/legacy-chat-tab-group-references'
import type { DesktopLayoutView } from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import {
  readStoredGroupViews,
  resolveViewedEditorTabs
} from '../../../../shared/workspace-layout/persistence/workspace-layout-stored-views'
import {
  loadWorkspaceLayoutParts,
  loadWorkspaceLayoutWithoutReport
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import {
  resolveGroupOrder,
  type OrderCandidate
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-order'
import {
  sliceWorkspaceSession,
  storedShareRefs
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import type {
  LoadedWorkspaceLayoutRead,
  WorkspaceLayoutLoadContext
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { resolveTabGroupOwners } from '../../../../shared/workspace-layout/tab-groups/tab-group-owners'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  LayoutTab,
  WorkspaceLayout
} from '../../../../shared/workspace-layout/workspace-layout-model'
import { pruneGroupLayout } from '../../../../shared/workspace-session/workspace-session-terminal-tab-close'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WorkspaceHeldLayout } from '../../../persistence/loading-store/workspace-sessions/held-layouts'

export type OverlayWorkspaceOutcome = {
  workspace: WorkspaceLayout
  removedTabIds?: ReadonlySet<string>
  /** The groups' views once removed copies' selections point at the kept tab. */
  groupViews?: DesktopLayoutView['groups'][string]
  /** Set when a removed tab collided with another entry/row id and needed a slice reload. */
  sliceLoaded?: LoadedWorkspaceLayoutRead
}

function hasDuplicateEntryId(entries: readonly Tab[], removedTabIds: ReadonlySet<string>): boolean {
  const seen = new Map<string, number>()
  for (const entry of entries) {
    if (!removedTabIds.has(entry.id)) {
      continue
    }
    const next = (seen.get(entry.id) ?? 0) + 1
    if (next > 1) {
      return true
    }
    seen.set(entry.id, next)
  }
  for (const entry of entries) {
    if (!removedTabIds.has(entry.id)) {
      continue
    }
    let matches = 0
    for (const candidate of entries) {
      if (candidate.id === entry.id && ++matches > 1) {
        return true
      }
    }
  }
  return false
}

function collectLayoutLeafIds(
  session: WorkspaceSessionState,
  wsKey: string,
  target: Set<string>
): void {
  for (const row of session.tabsByWorktree?.[wsKey] ?? []) {
    const layout = session.terminalLayoutsByTabId?.[row.id]
    if (!layout) {
      continue
    }
    for (const leafId of Object.keys(layout.ptyIdsByLeafId ?? {})) {
      target.add(leafId)
    }
    const stack = layout.root ? [layout.root] : []
    while (stack.length > 0) {
      const node = stack.pop()!
      if (node.type === 'leaf') {
        target.add(node.leafId)
      } else {
        stack.push(node.first, node.second)
      }
    }
  }
}

function hasSharedLeafWithOtherWorkspace(session: WorkspaceSessionState, wsKey: string): boolean {
  const ownLeaves = new Set<string>()
  collectLayoutLeafIds(session, wsKey, ownLeaves)
  if (ownLeaves.size === 0) {
    return false
  }
  const otherLeaves = new Set<string>()
  for (const otherKey of Object.keys(session.tabsByWorktree ?? {})) {
    if (otherKey === wsKey) {
      continue
    }
    otherLeaves.clear()
    collectLayoutLeafIds(session, otherKey, otherLeaves)
    for (const leafId of otherLeaves) {
      if (ownLeaves.has(leafId)) {
        return true
      }
    }
  }
  return false
}

function rebuildGroupsWithOrphanBrowsers(
  session: WorkspaceSessionState,
  wsKey: string,
  keptTabs: readonly LayoutTab[],
  orphanBrowserTabIds: ReadonlySet<string>
): WorkspaceLayout['groups'] {
  const rawStoredGroups = session.tabGroups?.[wsKey] ?? []
  const unifiedById = new Map<string, Tab>()
  for (const entry of session.unifiedTabs?.[wsKey] ?? []) {
    if (!unifiedById.has(entry.id)) {
      unifiedById.set(entry.id, entry)
    }
  }
  const rowById = new Map((session.tabsByWorktree?.[wsKey] ?? []).map((row) => [row.id, row]))
  const nonOrphanCandidates: OrderCandidate[] = []
  for (const tab of keptTabs) {
    if (orphanBrowserTabIds.has(tab.id)) {
      continue
    }
    const entry = unifiedById.get(tab.id)
    const row = tab.kind === 'terminal' ? rowById.get(tab.entityId) : undefined
    nonOrphanCandidates.push({
      id: tab.id,
      groupId: entry?.groupId,
      tabBarSortOrder: entry?.sortOrder,
      ...(row ? { rowSortOrder: row.sortOrder } : {}),
      createdAt: tab.createdAt
    })
  }
  const heldGroupIds = new Set(resolveTabGroupOwners(nonOrphanCandidates, rawStoredGroups).values())
  const savedActive = session.activeGroupIdByWorktree?.[wsKey]
  const activeGroupId =
    savedActive && heldGroupIds.has(savedActive)
      ? savedActive
      : rawStoredGroups.find((group) => heldGroupIds.has(group.id))?.id
  const rawCandidates: OrderCandidate[] = [
    ...nonOrphanCandidates,
    ...keptTabs
      .filter((tab) => orphanBrowserTabIds.has(tab.id))
      .map((tab) => ({ id: tab.id, groupId: activeGroupId, createdAt: tab.createdAt }))
  ]
  const { storedGroups, candidates } = normalizeLegacyChatGroupReferences(
    keptTabs,
    rawCandidates,
    rawStoredGroups
  )
  return resolveGroupOrder({
    storedGroups,
    candidates,
    workspaceKey: wsKey,
    mintId: nameBasedLoadContext().mintId
  })
}

export function pruneTransientTabsInWorkspace(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  wsKey: string,
  baseWs: WorkspaceLayout,
  heldEntry: WorkspaceHeldLayout | undefined,
  runtimeContext: () => WorkspaceLayoutLoadContext
): OverlayWorkspaceOutcome {
  const unifiedEntries = session.unifiedTabs?.[wsKey] ?? []
  // Only rows canonically owned by this workspace appear as terminal tabs in baseWs.
  const ownedTerminalEntityIds = new Set(
    baseWs.tabs.flatMap((tab) => (tab.kind === 'terminal' ? [tab.entityId] : []))
  )
  const ownedRows = (session.tabsByWorktree?.[wsKey] ?? []).filter((row) =>
    ownedTerminalEntityIds.has(row.id)
  )
  const { pruned, aliases } = resolveViewedEditorTabs(unifiedEntries, heldEntry?.views, ownedRows)
  const dropped = new Set([...[...pruned].map((entry) => entry.id), ...aliases.keys()])
  const removedTabIds = new Set(baseWs.tabs.flatMap((tab) => (dropped.has(tab.id) ? [tab.id] : [])))
  if (removedTabIds.size === 0) {
    return { workspace: baseWs }
  }
  const hasIdCollision =
    hasDuplicateEntryId(unifiedEntries, removedTabIds) ||
    (session.tabsByWorktree?.[wsKey] ?? []).some((row) => removedTabIds.has(row.id))
  if (hasIdCollision) {
    const stored = storedShareRefs(session, wsKey)
    const context = runtimeContext()
    if (stored && !hasSharedLeafWithOtherWorkspace(session, wsKey)) {
      const part = loadWorkspaceLayoutParts(
        hostId,
        sliceWorkspaceSession(session, [wsKey], new Set([stored.worktreeId]), { forRead: true }),
        { ...context, emptyGroupKeys: () => [] }
      ).loaded
      const reloadedWs = part.layout.workspaces[wsKey]
      if (reloadedWs) {
        return { workspace: reloadedWs, removedTabIds, sliceLoaded: part }
      }
    }
    recordLayoutFallback('runtime_overlay.transient_collision_whole_load')
    const full = loadWorkspaceLayoutWithoutReport(hostId, session, context)
    return { workspace: full.layout.workspaces[wsKey]!, removedTabIds, sliceLoaded: full }
  }

  const keptTabs = baseWs.tabs.filter((tab) => !removedTabIds.has(tab.id))
  const unifiedBrowserEntities = new Set(
    unifiedEntries.filter((entry) => entry.contentType === 'browser').map((entry) => entry.entityId)
  )
  const orphanBrowserTabIds = new Set(
    keptTabs
      .filter((tab) => tab.kind === 'browser' && !unifiedBrowserEntities.has(tab.entityId))
      .map((tab) => tab.id)
  )
  const groups =
    orphanBrowserTabIds.size > 0
      ? rebuildGroupsWithOrphanBrowsers(session, wsKey, keptTabs, orphanBrowserTabIds)
      : baseWs.groups
          .map((group) => {
            const filtered = group.tabOrder.filter((id) => !removedTabIds.has(id))
            return filtered.length === group.tabOrder.length
              ? group
              : { ...group, tabOrder: filtered }
          })
          .filter((group) => group.tabOrder.length > 0)
  const groupLayout = pruneGroupLayout(
    session.tabGroupLayouts?.[wsKey],
    new Set(groups.map((group) => group.id))
  )
  const next: WorkspaceLayout = { ...baseWs, tabs: keptTabs, groups }
  if (groupLayout) {
    next.groupLayout = groupLayout
  } else {
    delete next.groupLayout
  }
  const { storedGroups } = normalizeLegacyChatGroupReferences(
    keptTabs,
    [],
    session.tabGroups?.[wsKey] ?? []
  )
  const groupViews: DesktopLayoutView['groups'][string] = {}
  readStoredGroupViews(storedGroups, aliases, groupViews)
  return {
    workspace: next,
    removedTabIds,
    ...(storedGroups.length > 0 ? { groupViews } : {})
  }
}

export function omitRecordKeys<T>(
  record: Record<string, T> | undefined,
  removed: ReadonlySet<string>
): Record<string, T> | undefined {
  if (!record) {
    return undefined
  }
  let changed = false
  const next: Record<string, T> = {}
  for (const [key, value] of Object.entries(record)) {
    if (removed.has(key)) {
      changed = true
    } else {
      Object.defineProperty(next, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true
      })
    }
  }
  if (!changed) {
    return record
  }
  return Object.keys(next).length > 0 ? next : undefined
}
