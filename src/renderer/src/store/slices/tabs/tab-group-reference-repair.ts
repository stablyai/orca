import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

function collectLayoutGroupIds(node: TabGroupLayoutNode, groupIds: Set<string>): void {
  if (node.type === 'leaf') {
    groupIds.add(node.groupId)
    return
  }
  collectLayoutGroupIds(node.first, groupIds)
  collectLayoutGroupIds(node.second, groupIds)
}

export function layoutSpanningGroups(
  groups: readonly TabGroup[],
  existing?: TabGroupLayoutNode | null
): TabGroupLayoutNode {
  const first = existing ?? { type: 'leaf', groupId: groups[0].id }
  const laidOutGroupIds = new Set<string>()
  collectLayoutGroupIds(first, laidOutGroupIds)
  return groups
    .filter((group) => !laidOutGroupIds.has(group.id))
    .reduce<TabGroupLayoutNode>(
      (first, group) => ({
        type: 'split',
        direction: 'horizontal',
        first,
        second: { type: 'leaf', groupId: group.id }
      }),
      first
    )
}

/** Restore declared-owner rows omitted from a persisted tab order. */
export function appendOwnedTabIdsToGroups(
  groups: readonly TabGroup[],
  tabOwners: ReadonlyMap<string, string>
): TabGroup[] {
  const tabIdsByGroup = new Map<string, string[]>()
  for (const [tabId, groupId] of tabOwners) {
    const tabIds = tabIdsByGroup.get(groupId) ?? []
    tabIds.push(tabId)
    tabIdsByGroup.set(groupId, tabIds)
  }
  return groups.map((group) => {
    const ownedTabIds = tabIdsByGroup.get(group.id)
    if (!ownedTabIds) {
      return group
    }
    const orderedTabIds = new Set(group.tabOrder)
    const missingTabIds = ownedTabIds.filter((tabId) => !orderedTabIds.has(tabId))
    return missingTabIds.length > 0
      ? { ...group, tabOrder: [...group.tabOrder, ...missingTabIds] }
      : group
  })
}

/** Re-home tabs stranded by a dropped group so hydration cannot render a blank workspace. */
export function adoptGrouplessTabs(
  tabsByWorktree: Record<string, Tab[]>,
  groupsByWorktree: Record<string, TabGroup[]>,
  activeGroupIdByWorktree: Record<string, string>,
  layoutByWorktree: Record<string, TabGroupLayoutNode>
): void {
  for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
    const groups = groupsByWorktree[worktreeId] ?? []
    const owningGroupIdByTabId = new Map<string, string>()
    for (const group of groups) {
      for (const tabId of group.tabOrder) {
        owningGroupIdByTabId.set(tabId, owningGroupIdByTabId.get(tabId) ?? group.id)
      }
    }
    const orphanIds = tabs.filter((tab) => !owningGroupIdByTabId.has(tab.id)).map((tab) => tab.id)
    const host: TabGroup = groups.find((group) => group.floating !== true) ?? {
      id: createBrowserUuid(),
      worktreeId,
      activeTabId: null,
      tabOrder: [],
      recentTabIds: []
    }
    const adopted = orphanIds.length
      ? {
          ...host,
          tabOrder: [...host.tabOrder, ...orphanIds],
          activeTabId: host.activeTabId ?? orphanIds[0]
        }
      : host
    for (const tabId of orphanIds) {
      owningGroupIdByTabId.set(tabId, adopted.id)
    }
    tabsByWorktree[worktreeId] = tabs.map((tab) => {
      const owningGroupId = owningGroupIdByTabId.get(tab.id)
      return owningGroupId && tab.groupId !== owningGroupId
        ? { ...tab, groupId: owningGroupId }
        : tab
    })
    // A workspace whose only group floats also gets a main group, so the panel is never its active group.
    if (orphanIds.length || (groups.length > 0 && !groups.includes(host))) {
      const nextGroups = groups.includes(host)
        ? groups.map((group) => (group === host ? adopted : group))
        : [adopted, ...groups]
      groupsByWorktree[worktreeId] = nextGroups
      activeGroupIdByWorktree[worktreeId] ??= adopted.id
      layoutByWorktree[worktreeId] = layoutSpanningGroups(nextGroups, layoutByWorktree[worktreeId])
    }
  }
}
