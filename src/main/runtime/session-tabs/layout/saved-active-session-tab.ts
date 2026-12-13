import type {
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { cloneTerminalLayoutSnapshot } from '../../terminal/surface/mobile-session-layout-projection'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

/** Selects a listed row in the saved layout, whose tab ids differ from chat and browser row ids. */
export function withSavedActiveSessionTab(
  session: WorkspaceSessionState,
  worktreeId: string,
  row: RuntimeMobileSessionSnapshotTab | null
): WorkspaceSessionState {
  const entries = session.unifiedTabs?.[worktreeId] ?? []
  const savedId =
    row?.type === 'terminal'
      ? row.parentTabId
      : row?.type === 'agent-session'
        ? entries.find(
            (entry) => entry.contentType === 'agent-session' && entry.entityId === row.sessionId
          )?.id
        : row?.type === 'browser'
          ? entries.find(
              (entry) =>
                entry.contentType === 'browser' && entry.entityId === row.browserWorkspaceId
            )?.id
          : row?.id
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
        group === owner ? { ...group, activeTabId: savedId } : group
      )
    },
    activeGroupIdByWorktree: { ...session.activeGroupIdByWorktree, [worktreeId]: owner.id },
    activeTabIdByWorktree: { ...session.activeTabIdByWorktree, [worktreeId]: savedId }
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
              group.id === activeGroupId ? { ...group, activeTabId: tab.parentTabId } : group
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
