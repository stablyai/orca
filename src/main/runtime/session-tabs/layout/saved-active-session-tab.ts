import type {
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { cloneTerminalLayoutSnapshot } from '../../terminal/surface/mobile-session-layout-projection'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

/** The desktop's recency rule: the tab being left, then the tab picked, newest last. */
function withRecentPick<G extends { activeTabId: string | null; recentTabIds?: string[] }>(
  group: G,
  tabId: string
): G {
  const left = group.activeTabId
  const recent = (group.recentTabIds ?? []).filter((id) => id !== tabId && id !== left)
  if (left && left !== tabId) {
    recent.push(left)
  }
  return { ...group, activeTabId: tabId, recentTabIds: [...recent, tabId] }
}

/** Records in the live groups the pick `after` made over `before`. */
export function withLivePickHistory(
  before: RuntimeMobileSessionTabsSnapshot,
  after: RuntimeMobileSessionTabsSnapshot
): RuntimeMobileSessionTabsSnapshot {
  if (!after.tabGroups) {
    return after
  }
  const tabGroups = after.tabGroups.map((group) => {
    const was = before.tabGroups?.find((candidate) => candidate.id === group.id)
    return group.id === after.activeGroupId && group.activeTabId
      ? withRecentPick({ ...group, activeTabId: was?.activeTabId ?? null }, group.activeTabId)
      : group
  })
  return { ...after, tabGroups }
}

/** The saved tab id of a listed row; chat and browser rows are listed under other ids. */
function savedSessionTabId(
  session: WorkspaceSessionState,
  worktreeId: string,
  row: RuntimeMobileSessionSnapshotTab | null
): string | undefined {
  const entries = session.unifiedTabs?.[worktreeId] ?? []
  return row?.type === 'terminal'
    ? row.parentTabId
    : row?.type === 'agent-session'
      ? entries.find(
          (entry) => entry.contentType === 'agent-session' && entry.entityId === row.sessionId
        )?.id
      : row?.type === 'browser'
        ? entries.find(
            (entry) => entry.contentType === 'browser' && entry.entityId === row.browserWorkspaceId
          )?.id
        : row?.id
}

/** Whether the saved group names no tab, or another listed one than `shown`. A saved pick no listed
 *  row names is a tab not restored yet, so it is kept. */
export function savedPickLags(
  session: WorkspaceSessionState,
  worktreeId: string,
  snapshot: RuntimeMobileSessionTabsSnapshot,
  shown: RuntimeMobileSessionSnapshotTab
): boolean {
  const pick = session.tabGroups?.[worktreeId]?.find(
    (group) => group.id === snapshot.activeGroupId
  )?.activeTabId
  const savedId = (row: RuntimeMobileSessionSnapshotTab) =>
    savedSessionTabId(session, worktreeId, row)
  return pick !== savedId(shown) && (!pick || snapshot.tabs.some((row) => savedId(row) === pick))
}

/** Selects a listed row's tab in its saved group; the last-active terminal id stays a terminal's. */
export function withSavedActiveSessionTab(
  session: WorkspaceSessionState,
  worktreeId: string,
  row: RuntimeMobileSessionSnapshotTab | null
): WorkspaceSessionState {
  const savedId = savedSessionTabId(session, worktreeId, row)
  const owner = savedId
    ? session.tabGroups?.[worktreeId]?.find((group) => group.tabOrder.includes(savedId))
    : undefined
  if (!owner || !savedId) {
    return session
  }
  return {
    ...session,
    tabGroups: {
      ...session.tabGroups,
      [worktreeId]: session.tabGroups![worktreeId]!.map((group) =>
        group === owner ? withRecentPick(group, savedId) : group
      )
    },
    activeGroupIdByWorktree: { ...session.activeGroupIdByWorktree, [worktreeId]: owner.id }
  }
}

/** Selects a terminal pane in the saved layout, in the group the host shows. */
export function withSavedActiveTerminalPane(
  session: WorkspaceSessionState,
  worktreeId: string,
  tab: RuntimeMobileSessionTerminalTab,
  activeGroupId: string | null
): WorkspaceSessionState {
  const existingLayout = session.terminalLayoutsByTabId?.[tab.parentTabId]
  const nextLayouts = existingLayout
    ? {
        ...session.terminalLayoutsByTabId,
        [tab.parentTabId]: {
          ...cloneTerminalLayoutSnapshot(existingLayout),
          activeLeafId: tab.leafId
        }
      }
    : session.terminalLayoutsByTabId
  return {
    ...session,
    activeTabId: tab.parentTabId,
    activeTabIdByWorktree: {
      ...session.activeTabIdByWorktree,
      [worktreeId]: tab.parentTabId
    },
    ...(session.tabGroups?.[worktreeId]
      ? {
          tabGroups: {
            ...session.tabGroups,
            [worktreeId]: session.tabGroups[worktreeId].map((group) =>
              group.id === activeGroupId ? withRecentPick(group, tab.parentTabId) : group
            )
          }
        }
      : {}),
    ...(activeGroupId
      ? {
          activeGroupIdByWorktree: {
            ...session.activeGroupIdByWorktree,
            [worktreeId]: activeGroupId
          }
        }
      : {}),
    terminalLayoutsByTabId: nextLayouts
  }
}
