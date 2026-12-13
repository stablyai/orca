import { canShowRightSidebarForView } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import type { PluginHostPanel } from '../../../../../shared/plugins/plugin-list-entry'
import type { AppState } from '@/store/types'

/** Why the panel is not on screen now, or null when it is the open right-sidebar tab or the page on screen. */
export function pluginPanelNotShownReason(
  state: Pick<AppState, 'activeView' | 'activeWorktreeId' | 'rightSidebarOpen' | 'rightSidebarTab'>,
  tabKey: string,
  placement?: PluginHostPanel['placement']
): string | null {
  if (placement === 'left-navigation') {
    // A page's route is its panel key.
    return state.activeView === tabKey ? null : 'Orca is not showing this plugin page'
  }
  if (!canShowRightSidebarForView(state.activeView) || !state.activeWorktreeId) {
    return 'Orca is not showing a workspace'
  }
  if (!state.rightSidebarOpen) {
    return 'the right sidebar is closed'
  }
  return state.rightSidebarTab === tabKey ? null : 'the right sidebar shows another tab'
}
