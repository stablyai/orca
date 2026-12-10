import { isAgentSubjectUnread } from '@/attention/agent-attention-acknowledgement'
import { readAgentRowTurnRecords } from '@/components/dashboard/rows/dashboard-row-bucket'
import type { AppState } from '@/store/types'
import { isWorkspaceFlagSet } from '@/store/slices/workspace-attention/workspace-unread-flag-reads'

/**
 * The wash behind a tab with unread agent output. In a grid cell it takes the cell header's green (a
 * tint and a thin ring), so a green cell shows which of its tabs holds the unread output; elsewhere
 * it is the usual faint highlight.
 */
export function tabUnreadWashClassName(inGridCell: boolean): string {
  return inGridCell
    ? // Dark surfaces need a stronger tint for the same contrast.
      'bg-grid-view-unread/15 dark:bg-grid-view-unread/25 ring-1 ring-inset ring-grid-view-unread'
    : 'bg-annotation-highlight/10'
}

type GridTabUnreadState = Pick<
  AppState,
  | 'agentStatusByPaneKey'
  | 'acknowledgedAgentsByPaneKey'
  | 'unreadTerminalTabs'
  | 'unreadAgentCompletionPanes'
  | 'tabsByWorktree'
> &
  Parameters<typeof isWorkspaceFlagSet>[0]

function hasUnreadAgentTurn(state: GridTabUnreadState, paneKeys: Iterable<string>): boolean {
  const records = readAgentRowTurnRecords(state)
  for (const paneKey of paneKeys) {
    if (isAgentSubjectUnread(records, paneKey)) {
      return true
    }
  }
  return false
}

/** Whether some tab of the workspace carries unread of its own: a marker or an unacknowledged turn. */
function workspaceHasTabUnread(state: GridTabUnreadState, worktreeId: string): boolean {
  const { projection } = state.agentStatusByPaneKey
  const terminalTabIds = new Set((state.tabsByWorktree[worktreeId] ?? []).map((tab) => tab.id))
  return (
    Object.keys(state.unreadTerminalTabs).some(
      (tabId) => state.unreadTerminalTabs[tabId] && terminalTabIds.has(tabId)
    ) ||
    Object.keys(state.unreadAgentCompletionPanes).some(
      (paneKey) =>
        state.unreadAgentCompletionPanes[paneKey] && projection.rowWorktree(paneKey) === worktreeId
    ) ||
    hasUnreadAgentTurn(state, projection.keys(worktreeId))
  )
}

/**
 * In a grid cell a tab is unread by the cell header's own rule, whether it is shown or behind
 * another tab: one of its agents finished a turn nobody acknowledged (some leave no tab marker, as a
 * dispatched worker's result goes to its coordinator), or the workspace's unread flag is set and no
 * tab carries unread of its own (its marker was dropped, which never clears the flag), in which
 * case the flag is its agent tabs' output.
 */
export function gridTabHasUnread(
  state: GridTabUnreadState,
  worktreeId: string,
  statusTabId: string
): boolean {
  const paneKeys = [...state.agentStatusByPaneKey.projection.tabKeys(statusTabId)]
  if (hasUnreadAgentTurn(state, paneKeys)) {
    return true
  }
  return (
    paneKeys.length > 0 &&
    isWorkspaceFlagSet(state, worktreeId) &&
    !workspaceHasTabUnread(state, worktreeId)
  )
}
