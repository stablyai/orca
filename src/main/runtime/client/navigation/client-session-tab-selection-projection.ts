import type { RuntimeMobileSessionClientTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { pickNextActiveTabAfterClose } from '#shared/workspace-session/workspace-session-terminal-tab-close'
import { findClosedGroupSuccessorId } from '#shared/workspace-layout/tab-groups/tab-group-layout-tree'

export type ClientSessionTabSelection = {
  activeTabId: string | null
  activeGroupId: string | null
  activeTabIdByGroupId: Readonly<Record<string, string>>
  /** Most recent last; drives fallback after close. */
  recentTabIds?: string[]
  /** Epoch ms of this client's last explicit pick (comparison baseline even after replacement). */
  selectedAt?: number
  /** True when `activeTabId` was moved automatically by chat replacement, not explicitly picked. */
  selectedAtReplaced?: boolean
}

/** Last-shown topology locates the closed tab/group. */
export type ClientSessionTabTopology = Pick<
  RuntimeMobileSessionTabsResult,
  'tabGroups' | 'tabGroupLayout'
>

export function emptyClientSessionTabSelection(): ClientSessionTabSelection {
  return { activeTabId: null, activeGroupId: null, activeTabIdByGroupId: {} }
}

export function topLevelTabId(tab: RuntimeMobileSessionClientTab): string {
  if (tab.type === 'terminal') {
    return tab.parentTabId
  }
  return tab.id
}

function findTabByTopLevelId(
  snapshot: RuntimeMobileSessionTabsResult,
  topLevelId: string | null | undefined
): RuntimeMobileSessionClientTab | null {
  if (!topLevelId) {
    return null
  }
  return snapshot.tabs.find((tab) => topLevelTabId(tab) === topLevelId) ?? null
}

function findGroupIdByTopLevelTabId(
  tabGroups: RuntimeMobileSessionTabsResult['tabGroups'],
  topLevelId: string | null
): string | undefined {
  return topLevelId
    ? tabGroups?.find((group) => group.tabOrder.includes(topLevelId))?.id
    : undefined
}

export function deriveClientSessionTabSelection(
  snapshot: RuntimeMobileSessionTabsResult
): ClientSessionTabSelection {
  return {
    activeTabId: snapshot.activeTabId,
    activeGroupId: snapshot.activeGroupId,
    activeTabIdByGroupId: Object.fromEntries(
      snapshot.tabGroups?.flatMap((group) =>
        group.activeTabId ? [[group.id, group.activeTabId] as const] : []
      ) ?? []
    ),
    recentTabIds: snapshot.tabGroups?.flatMap((group) => group.recentTabIds ?? []) ?? []
  }
}

function retainedPickFields(
  selection: ClientSessionTabSelection,
  keepsSelection: boolean
): Pick<ClientSessionTabSelection, 'selectedAt' | 'selectedAtReplaced'> {
  if (selection.selectedAt === undefined) {
    return {}
  }
  const replaced = !keepsSelection || selection.selectedAtReplaced === true
  return {
    selectedAt: selection.selectedAt,
    ...(replaced ? { selectedAtReplaced: true } : {})
  }
}

export function activateClientSessionTabSelection(
  snapshot: RuntimeMobileSessionTabsResult,
  selection: ClientSessionTabSelection,
  activeTabId: string,
  options?: { selectedAt?: number }
): ClientSessionTabSelection {
  const activeTab = snapshot.tabs.find((tab) => tab.id === activeTabId)
  if (!activeTab) {
    return selection
  }
  const activeTopLevelTabId = topLevelTabId(activeTab)
  const activeGroupId = findGroupIdByTopLevelTabId(snapshot.tabGroups, activeTopLevelTabId)
  const presentTabIds = new Set(snapshot.tabs.map(topLevelTabId))
  const pickFields =
    options?.selectedAt !== undefined
      ? { selectedAt: options.selectedAt }
      : retainedPickFields(selection, activeTabId === selection.activeTabId)
  return {
    activeTabId,
    activeGroupId: activeGroupId ?? selection.activeGroupId,
    activeTabIdByGroupId: activeGroupId
      ? { ...selection.activeTabIdByGroupId, [activeGroupId]: activeTopLevelTabId }
      : selection.activeTabIdByGroupId,
    recentTabIds: [
      ...(selection.recentTabIds ?? []).filter(
        (id) => id !== activeTopLevelTabId && presentTabIds.has(id)
      ),
      activeTopLevelTabId
    ],
    ...pickFields
  }
}

export function projectClientSessionTabSelection(
  snapshot: RuntimeMobileSessionTabsResult,
  selection: ClientSessionTabSelection,
  before?: ClientSessionTabTopology
): { snapshot: RuntimeMobileSessionTabsResult; selection: ClientSessionTabSelection } {
  const pickedTab = snapshot.tabs.find((tab) => tab.id === selection.activeTabId)
  const pickedTopLevelTabId = pickedTab ? topLevelTabId(pickedTab) : null
  const pickedGroupId = findGroupIdByTopLevelTabId(snapshot.tabGroups, pickedTopLevelTabId)
  const activeTabIdByGroupId: Record<string, string> = {}
  const tabGroups = snapshot.tabGroups?.map((group) => {
    const selected =
      group.id === pickedGroupId ? pickedTopLevelTabId : selection.activeTabIdByGroupId[group.id]
    // Match desktop close/move using this client's recency.
    const activeTabId =
      selected && !group.tabOrder.includes(selected)
        ? pickNextActiveTabAfterClose(
            {
              tabOrder:
                before?.tabGroups?.find((candidate) => candidate.id === group.id)?.tabOrder ??
                group.tabOrder,
              // Legacy selections lack recency; fall back to the host's.
              recentTabIds: selection.recentTabIds ?? group.recentTabIds
            },
            new Set([selected]),
            group.tabOrder,
            new Set(group.tabOrder)
          )
        : (selected ?? group.tabOrder[0] ?? null)
    if (activeTabId) {
      activeTabIdByGroupId[group.id] = activeTabId
    }
    return { ...group, activeTabId }
  })
  const shownGroups = tabGroups?.filter((group) => group.tabOrder.length > 0)
  // Match desktop collapseGroupLayout: hand an empty group to the adjacent group.
  const successorGroupId =
    selection.activeGroupId && before?.tabGroupLayout
      ? findClosedGroupSuccessorId(before.tabGroupLayout, selection.activeGroupId)
      : null
  const selectedGroup =
    shownGroups?.find((group) => group.id === selection.activeGroupId) ??
    shownGroups?.find((group) => group.id === successorGroupId) ??
    shownGroups?.[0]
  const activeTab =
    pickedTab ??
    findTabByTopLevelId(snapshot, selectedGroup?.activeTabId) ??
    findTabByTopLevelId(snapshot, selectedGroup?.tabOrder[0]) ??
    snapshot.tabs[0] ??
    null
  const shownGroupId = pickedTab
    ? pickedGroupId
    : findGroupIdByTopLevelTabId(tabGroups, activeTab ? topLevelTabId(activeTab) : null)
  const activeGroupId =
    shownGroupId ??
    (selection.activeGroupId && tabGroups?.some((group) => group.id === selection.activeGroupId)
      ? selection.activeGroupId
      : null) ??
    tabGroups?.[0]?.id ??
    null
  const nextSelection: ClientSessionTabSelection = {
    activeTabId: activeTab?.id ?? null,
    activeGroupId,
    activeTabIdByGroupId,
    ...(selection.recentTabIds ? { recentTabIds: selection.recentTabIds } : {}),
    ...retainedPickFields(selection, activeTab?.id === selection.activeTabId)
  }
  return {
    selection: nextSelection,
    snapshot: {
      ...snapshot,
      activeGroupId,
      activeTabId: activeTab?.id ?? null,
      activeTabType: activeTab?.type ?? null,
      ...(tabGroups ? { tabGroups } : {}),
      tabs: snapshot.tabs.map((tab) => ({ ...tab, isActive: tab.id === activeTab?.id }))
    }
  }
}
