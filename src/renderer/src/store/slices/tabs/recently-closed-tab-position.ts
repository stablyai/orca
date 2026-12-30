import { recordLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import {
  pinnedRunEnd,
  tabOrderAnchor
} from '../../../../../shared/workspace-layout/tab-groups/tab-order'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../types'

export type RecentlyClosedTabPosition = {
  tabBarIndex?: number
  groupId?: string
  groupIndex?: number
  isPinned?: boolean
}

/** Share worktree position index across bulk closes; per-tab order/group rescans make close-all cubic. */
export type RecentlyClosedTabPositionIndex = {
  positionFor: (entityId: string, tabId?: string) => RecentlyClosedTabPosition | undefined
}

export function createRecentlyClosedTabPositionIndex(
  state: Pick<AppState, 'tabBarOrderByWorktree' | 'groupsByWorktree' | 'unifiedTabsByWorktree'>,
  worktreeId: string
): RecentlyClosedTabPositionIndex {
  const tabBarOrder = state.tabBarOrderByWorktree?.[worktreeId]
  const unifiedTabs = state.unifiedTabsByWorktree?.[worktreeId] ?? []
  const groups = state.groupsByWorktree?.[worktreeId] ?? []

  // First occurrence wins everywhere, matching the `indexOf`/`find` scans this replaces.
  const tabBarIndexByEntityId = new Map<string, number>()
  const tabByEntityId = new Map<string, (typeof unifiedTabs)[number]>()
  const tabById = new Map<string, (typeof unifiedTabs)[number]>()
  for (const tab of unifiedTabs) {
    if (!tabByEntityId.has(tab.entityId)) {
      tabByEntityId.set(tab.entityId, tab)
    }
    if (!tabById.has(tab.id)) {
      tabById.set(tab.id, tab)
    }
  }
  const tabBarEntityIdsByGroupId = new Map<string, (string | undefined)[]>()
  tabBarOrder?.forEach((entityId, index) => {
    if (!tabBarIndexByEntityId.has(entityId)) {
      tabBarIndexByEntityId.set(entityId, index)
    }
    const tab = tabByEntityId.get(entityId)
    if (!tab?.groupId) {
      return
    }
    const bucket = tabBarEntityIdsByGroupId.get(tab.groupId)
    if (bucket) {
      bucket.push(tab.entityId)
    } else {
      tabBarEntityIdsByGroupId.set(tab.groupId, [tab.entityId])
    }
  })

  const groupById = new Map<string, (typeof groups)[number]>()
  const tabOrderIndexByGroupId = new Map<string, Map<string, number>>()
  const groupOrderMatchesTabBarByGroupId = new Map<string, boolean>()
  for (const group of groups) {
    if (groupById.has(group.id)) {
      continue
    }
    groupById.set(group.id, group)
    const indexByTabId = new Map<string, number>()
    const groupTabEntityIds = group.tabOrder.map((tabId, index) => {
      if (!indexByTabId.has(tabId)) {
        indexByTabId.set(tabId, index)
      }
      return tabById.get(tabId)?.entityId
    })
    tabOrderIndexByGroupId.set(group.id, indexByTabId)
    const tabBarGroupEntityIds = tabBarEntityIdsByGroupId.get(group.id) ?? []
    groupOrderMatchesTabBarByGroupId.set(
      group.id,
      groupTabEntityIds.length === tabBarGroupEntityIds.length &&
        groupTabEntityIds.every((entityId, index) => entityId === tabBarGroupEntityIds[index])
    )
  }

  return {
    positionFor: (entityId, tabId) => {
      const tabBarIndex = tabBarOrder
        ? (tabBarIndexByEntityId.get(tabId ?? entityId) ??
          tabBarIndexByEntityId.get(entityId) ??
          -1)
        : -1
      const unifiedTab = tabId ? tabById.get(tabId) : tabByEntityId.get(entityId)
      const group = unifiedTab ? groupById.get(unifiedTab.groupId) : undefined
      const groupIndex =
        group && unifiedTab ? (tabOrderIndexByGroupId.get(group.id)?.get(unifiedTab.id) ?? -1) : -1
      if (tabBarIndex < 0 && (!group || groupIndex < 0)) {
        return undefined
      }
      const groupOrderMatchesTabBar =
        !group || (groupOrderMatchesTabBarByGroupId.get(group.id) ?? true)
      return {
        ...(tabBarIndex >= 0 && groupOrderMatchesTabBar ? { tabBarIndex } : {}),
        ...(group && groupIndex >= 0 ? { groupId: group.id, groupIndex } : {}),
        ...(unifiedTab?.isPinned ? { isPinned: true } : {})
      }
    }
  }
}

export function getRecentlyClosedTabPosition(
  state: Pick<AppState, 'tabBarOrderByWorktree' | 'groupsByWorktree' | 'unifiedTabsByWorktree'>,
  worktreeId: string,
  entityId: string
): RecentlyClosedTabPosition | undefined {
  return createRecentlyClosedTabPositionIndex(state, worktreeId).positionFor(entityId)
}

/** Another archive can remove siblings while the host is confirming this close. */
export function survivingTabIndex(
  before: readonly string[] | undefined,
  after: readonly string[] | undefined,
  index: number | undefined
): number | undefined {
  if (!index || !before || !after || before === after || after.length === 0) {
    return index
  }
  const remaining = new Set(after)
  let kept = 0
  for (let i = 0; i < index; i++) {
    if (remaining.has(before[i])) {
      kept++
    }
  }
  return kept
}

export function insertTabAtRecentlyClosedPosition(
  order: readonly string[],
  tabId: string,
  position?: RecentlyClosedTabPosition
): string[] {
  const nextOrder = order.filter((id) => id !== tabId)
  const index = position?.tabBarIndex
  if (index === undefined) {
    return [...nextOrder, tabId]
  }
  nextOrder.splice(Math.min(Math.max(index, 0), nextOrder.length), 0, tabId)
  return nextOrder
}

type RestoreState = Pick<
  AppState,
  | 'tabBarOrderByWorktree'
  | 'groupsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'setTabBarOrder'
  | 'reorderUnifiedTabs'
  | 'pinTab'
> &
  Parameters<typeof recordLayoutApply>[0]

export function restoreRecentlyClosedTabPosition(
  getState: () => RestoreState,
  worktreeId: string,
  entity: string | Tab,
  position?: RecentlyClosedTabPosition
): void {
  if (!position) {
    return
  }
  // A closed split's tab came back in another group; find it there, still pinned.
  const groupId = (getState().groupsByWorktree?.[worktreeId] ?? []).some(
    (group) => group.id === position.groupId
  )
    ? position.groupId
    : undefined
  if (position.isPinned) {
    pinReopenedTab(getState, worktreeId, entity, groupId)
  }
  restoreHere(getState, worktreeId, entity, position)
  // Main moves the reopened tab to where the window shows it, wherever that came from.
  recordReopenedTabPosition(getState(), worktreeId, entity, { ...position, groupId })
}

function findReopenedTab(
  state: Pick<AppState, 'unifiedTabsByWorktree'>,
  worktreeId: string,
  entity: string | Tab,
  groupId: string | undefined
) {
  return (state.unifiedTabsByWorktree?.[worktreeId] ?? []).find(
    (candidate) =>
      (typeof entity === 'string' ? candidate.entityId === entity : candidate.id === entity.id) &&
      (groupId === undefined || candidate.groupId === groupId)
  )
}

/** Pins before the move: pinning sends a tab to the end of the pinned run, the move then puts it at its index. */
function pinReopenedTab(
  getState: () => RestoreState,
  worktreeId: string,
  entity: string | Tab,
  groupId: string | undefined
): void {
  const state = getState()
  const tab = findReopenedTab(state, worktreeId, entity, groupId)
  if (tab && !tab.isPinned) {
    state.pinTab(tab.id, {
      recordInteraction: false,
      // Why: recordReopenedTabPosition pins main's copy in the same move.
      layoutOwnerHandled: true
    })
  }
}

function restoreHere(
  getState: () => RestoreState,
  worktreeId: string,
  entity: string | Tab,
  position: RecentlyClosedTabPosition
): void {
  const state = getState()
  const order = state.tabBarOrderByWorktree?.[worktreeId]
  // Chats are placed by their group alone; this order never lists them.
  const isChat =
    findReopenedTab(state, worktreeId, entity, undefined)?.contentType === 'agent-session'
  if (order && !isChat && typeof state.setTabBarOrder === 'function') {
    const entityId = typeof entity === 'string' ? entity : entity.entityId
    state.setTabBarOrder(worktreeId, insertTabAtRecentlyClosedPosition(order, entityId, position))
  }

  if (position?.groupIndex === undefined) {
    return
  }
  const unifiedTab = findReopenedTab(getState(), worktreeId, entity, position.groupId)
  if (!unifiedTab) {
    return
  }
  const group = (getState().groupsByWorktree?.[worktreeId] ?? []).find(
    (candidate) => candidate.id === unifiedTab.groupId
  )
  if (!group) {
    return
  }
  if (typeof getState().reorderUnifiedTabs === 'function') {
    const tabs = getState().unifiedTabsByWorktree?.[worktreeId] ?? []
    getState().reorderUnifiedTabs(
      group.id,
      insertTabAtRecentlyClosedPosition(group.tabOrder, unifiedTab.id, {
        tabBarIndex: indexInPinRun(group.tabOrder, tabs, unifiedTab, position.groupIndex)
      }),
      {
        recordInteraction: false,
        // Why: restoreRecentlyClosedTabPosition records the reopened tab's place as one move.
        layoutOwnerHandled: true
      }
    )
  }
}

/** Pins can change between close and reopen; keep the saved index inside the tab's own run. */
function indexInPinRun(
  order: readonly string[],
  tabs: readonly Pick<Tab, 'id' | 'isPinned'>[],
  tab: Pick<Tab, 'id' | 'isPinned'>,
  index: number
): number {
  const runEnd = pinnedRunEnd(
    order.filter((id) => id !== tab.id),
    new Map(tabs.map((candidate) => [candidate.id, candidate]))
  )
  return tab.isPinned ? Math.min(index, runEnd) : Math.max(index, runEnd)
}

function recordReopenedTabPosition(
  state: RestoreState,
  worktreeId: string,
  entity: string | Tab,
  { groupId, isPinned }: RecentlyClosedTabPosition
): void {
  const tab = findReopenedTab(state, worktreeId, entity, groupId)
  const group = tab
    ? (state.groupsByWorktree[worktreeId] ?? []).find((candidate) => candidate.id === tab.groupId)
    : undefined
  const index = tab && group ? group.tabOrder.indexOf(tab.id) : -1
  if (tab && group && index !== -1) {
    recordLayoutApply(state, worktreeId, {
      type: 'moveTab',
      tabId: tab.id,
      toGroupId: group.id,
      index,
      afterTabId: tabOrderAnchor(group.tabOrder, index),
      ...(isPinned ? { isPinned: true } : {})
    })
  }
}
