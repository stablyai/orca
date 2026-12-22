import { canShowRightSidebarForView } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { readSharedBotPendingOpen } from '@/lib/shared-bot-pending-open'
import type { AppState } from '@/store/types'

/** Why the panel is not on screen now, or null when it is the open right-sidebar tab. */
export function pluginPanelNotShownReason(
  state: Pick<
    AppState,
    | 'activeView'
    | 'activeWorktreeId'
    | 'rightSidebarOpen'
    | 'rightSidebarTab'
    | 'rightSidebarEffectiveTab'
    | 'activePendingCreationId'
    | 'pendingWorktreeCreations'
  >,
  tabKey: string
): string | null {
  if (!canShowRightSidebarForView(state.activeView) || !state.activeWorktreeId) {
    return 'Orca is not showing a workspace'
  }
  if (selectWorktreeCreationSurfaceShown(state)) {
    return 'the workspace creation surface is covering the panel'
  }
  if (!state.rightSidebarOpen) {
    return 'the right sidebar is closed'
  }
  if (readSharedBotPendingOpen() !== null) {
    return 'a shared agent is opening in the right sidebar'
  }
  const displayedTab = state.rightSidebarEffectiveTab ?? state.rightSidebarTab
  return displayedTab === tabKey ? null : 'the right sidebar shows another tab'
}
