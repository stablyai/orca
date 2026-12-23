import { canShowRightSidebarForView } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import type { AppState } from '@/store/types'

/** Why the panel is not on screen now, or null when it is the open right-sidebar tab. */
export function pluginPanelNotShownReason(
  state: Pick<
    AppState,
    'activeView' | 'activeWorktreeId' | 'rightSidebarOpen' | 'rightSidebarTab'
  > &
    Partial<Pick<AppState, 'rightSidebarEffectiveTab' | 'rightSidebarSecondaryEffectiveTab'>>,
  tabKey: string
): string | null {
  if (!canShowRightSidebarForView(state.activeView) || !state.activeWorktreeId) {
    return 'Orca is not showing a workspace'
  }
  if (!state.rightSidebarOpen) {
    return 'the right sidebar is closed'
  }
  const primaryShown = state.rightSidebarEffectiveTab ?? state.rightSidebarTab
  return primaryShown === tabKey || state.rightSidebarSecondaryEffectiveTab === tabKey
    ? null
    : 'the right sidebar shows another tab'
}
