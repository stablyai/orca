import type { AppState } from '@/store/types'
import { getActivityTerminalPortals } from '@/components/activity/terminal-portal/activity-terminal-portal'

export type ShownTerminalTabsState = Pick<
  AppState,
  'activeView' | 'activeWorktreeId' | 'groupsByWorktree' | 'unifiedTabsByWorktree'
>

/**
 * The workspace's terminal tabs the window draws now, as the terminal overlay decides: the active
 * tab of each group of the active workspace in the Terminal view, plus any Activity portals. A drawn
 * slept pane starts when it reconnects, so callers keep its binding; a mounted but hidden pane only
 * starts on its next reveal.
 */
export function shownTerminalTabIds(
  state: ShownTerminalTabsState,
  worktreeId: string
): ReadonlySet<string> {
  const shown = new Set<string>()
  if (state.activeView === 'terminal' && state.activeWorktreeId === worktreeId) {
    const activeTabIds = new Set(
      (state.groupsByWorktree[worktreeId] ?? []).map((group) => group.activeTabId)
    )
    for (const tab of state.unifiedTabsByWorktree[worktreeId] ?? []) {
      if (activeTabIds.has(tab.id)) {
        shown.add(tab.entityId)
      }
    }
  }
  for (const portal of getActivityTerminalPortals()) {
    if (portal.worktreeId === worktreeId) {
      shown.add(portal.tabId)
    }
  }
  return shown
}
