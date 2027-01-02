import { selectOpenPluginPage } from '@/store/open-plugin-page'
import { canShowRightSidebarForView } from '@/store/slices/right-sidebar/right-sidebar-visibility'
import type { AppState } from '@/store/types'

/** Why the panel is not on screen now, or null when it is the open right-sidebar tab. */
export function pluginPanelNotShownReason(
  state: Pick<AppState, 'activeView' | 'activeWorktreeId' | 'rightSidebarOpen' | 'rightSidebarTab'>,
  tabKey: string
): string | null {
  if (!canShowRightSidebarForView(state.activeView) || !state.activeWorktreeId) {
    return 'Orca is not showing a workspace'
  }
  if (!state.rightSidebarOpen) {
    return 'the right sidebar is closed'
  }
  return state.rightSidebarTab === tabKey ? null : 'the right sidebar shows another tab'
}

/** Why the plugin page is not on screen now, or null when it is the open page. */
export function pluginPageNotShownReason(
  state: Pick<AppState, 'activeView' | 'worktreeNavHistory' | 'worktreeNavHistoryIndex'>,
  tabKey: string
): string | null {
  const openPage = selectOpenPluginPage(state)
  return openPage?.tabKey === tabKey ? null : 'the plugin page is not open'
}
