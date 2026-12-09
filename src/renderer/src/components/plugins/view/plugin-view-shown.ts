import { canShowRightSidebarForView } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import type { AppState } from '@/store/types'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface-state'

/** Why the panel is not on screen now, or null when it is the open right-sidebar tab. */
export function pluginPanelNotShownReason(
  state: Pick<
    AppState,
    | 'activeView'
    | 'activeWorktreeId'
    | 'rightSidebarOpen'
    | 'rightSidebarTab'
    | 'activePendingCreationId'
    | 'pendingWorktreeCreations'
  >,
  tabKey: string
): string | null {
  if (!canShowRightSidebarForView(state.activeView) || !state.activeWorktreeId) {
    return 'Orca is not showing a workspace'
  }
  // The sidebar holds a placeholder while a workspace is created, whatever tab is stored.
  if (selectWorktreeCreationSurfaceShown(state)) {
    return 'Orca is creating a workspace'
  }
  if (!state.rightSidebarOpen) {
    return 'the right sidebar is closed'
  }
  return state.rightSidebarTab === tabKey ? null : 'the right sidebar shows another tab'
}
