import type {
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabGroup,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { appendBrowserTabOrder } from '../../session-lifecycle/projection/mobile-session-browser-group-projection'
import {
  appendChatTabOrder,
  mergeMobileSessionTabGroups
} from '../../session-lifecycle/projection/mobile-session-tab-merge'
import { liveTabGroupsFromSaved } from '../layout/headless-chat-tab-group-ids'

export function buildHydratedMobileSessionTabGroups(args: {
  worktreeId: string
  session: WorkspaceSessionState
  currentNavigation: RuntimeMobileSessionTabsSnapshot | undefined
  existing: RuntimeMobileSessionTabsSnapshot | undefined
  mergedTabs: readonly RuntimeMobileSessionSnapshotTab[]
  mergedActiveTab: RuntimeMobileSessionSnapshotTab | null
  groupId: string
  tabOrder: string[]
}): {
  nextTabGroups: RuntimeMobileSessionTabGroup[]
  hasCurrentNavigation: boolean
  navigationLayout: RuntimeMobileSessionTabsSnapshot['tabGroupLayout']
  navigationActiveGroupId: string | null | undefined
  activeTopLevelId: string | null
} {
  const {
    worktreeId,
    session,
    currentNavigation,
    existing,
    mergedTabs,
    mergedActiveTab,
    groupId,
    tabOrder
  } = args
  // Editors ride with browsers: both keep their persisted group, unlike terminal parents.
  const mergedBrowserOrder = mergedTabs
    .filter((tab) => tab.type === 'browser' || tab.type === 'markdown' || tab.type === 'file')
    .map((tab) => tab.id)
  // Restore persisted split groups or cold rebuilds coalesce them into one.
  const savedLiveGroups = liveTabGroupsFromSaved(
    session.tabGroups?.[worktreeId],
    session.unifiedTabs?.[worktreeId]
  )
  const hasCurrentNavigation = currentNavigation?.tabGroups !== undefined
  const navigationGroups = hasCurrentNavigation ? currentNavigation.tabGroups : savedLiveGroups
  const navigationLayout = hasCurrentNavigation
    ? currentNavigation.tabGroupLayout
    : session.tabGroupLayouts?.[worktreeId]
  const navigationActiveGroupId = hasCurrentNavigation
    ? currentNavigation.activeGroupId
    : session.activeGroupIdByWorktree?.[worktreeId]
  const activeTopLevelId = !mergedActiveTab
    ? null
    : mergedActiveTab.type === 'terminal'
      ? mergedActiveTab.parentTabId
      : mergedActiveTab.id
  // Saved groups without a saved active group record no selection; keep the restored tab selected.
  const restoredGroups =
    hasCurrentNavigation || navigationActiveGroupId || !activeTopLevelId
      ? navigationGroups
      : navigationGroups?.map((group) =>
          group.activeTabId === null && group.tabOrder.includes(activeTopLevelId)
            ? { ...group, activeTabId: activeTopLevelId }
            : group
        )
  const activeTerminalTab: RuntimeMobileSessionTerminalTab | null =
    mergedActiveTab?.type === 'terminal' ? mergedActiveTab : null
  const rebuiltTabGroups: RuntimeMobileSessionTabGroup[] = restoredGroups
    ? appendBrowserTabOrder(
        mergeMobileSessionTabGroups(
          worktreeId,
          restoredGroups,
          mergedTabs,
          activeTerminalTab,
          savedLiveGroups
        ),
        mergedBrowserOrder
      )
    : [{ id: groupId, activeTabId: activeTopLevelId ?? tabOrder[0] ?? null, tabOrder }]
  return {
    nextTabGroups: appendChatTabOrder(rebuiltTabGroups, existing?.tabGroups, mergedTabs),
    hasCurrentNavigation,
    navigationLayout,
    navigationActiveGroupId,
    activeTopLevelId
  }
}
