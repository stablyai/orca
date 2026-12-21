import type { AppState } from '@/store/types'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { CLOSE_WORKSPACE_BOARD_EVENT } from '../../../components/sidebar/workspace-board/surface/workspace-board-open-state'
import { revealFloatingWorkspacePanel } from '../../../components/floating-terminal/workspace/floating-workspace-panel-reveal'
import { markVisited, readPreviousActive } from './worktree-activation-visit'
import {
  getActiveWorkspaceExecutionHostId,
  reselectWorkspaceKeepingHost
} from '../ownership/active-workspace-host'

type FloatingPanelState = Pick<
  AppState,
  'settings' | 'updateSettings' | 'floatingWorkspacePanelOpen'
>

type OverlayDismissState = Partial<
  Pick<AppState, 'agentDashboardDrawerOpen' | 'setAgentDashboardDrawerOpen'>
>

export function dismissWorkspaceOverlays(state: OverlayDismissState): void {
  if (state.agentDashboardDrawerOpen) {
    state.setAgentDashboardDrawerOpen?.(false)
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CLOSE_WORKSPACE_BOARD_EVENT))
  }
}

/** Reveal floating workspaces in their panel (main selection would blank it); others become visited main selection. createdTabIds protects requested empty groups from activation pruning. */
export function revealWorkspaceSurface(
  state: FloatingPanelState &
    OverlayDismissState &
    Pick<
      AppState,
      | 'setActiveView'
      | 'setActiveWorktree'
      | 'markWorktreeVisited'
      | 'recordWorktreeVisit'
      | 'isNavigatingHistory'
      | 'revealWorktreeInSidebar'
      | 'activeWorktreeId'
      | 'activeWorkspaceExecutionHostId'
    >,
  worktreeId: string,
  createdTabIds?: readonly string[],
  options?: { dismissOverlays?: boolean }
): void {
  if (isFloatingWorkspaceId(worktreeId)) {
    if (revealFloatingWorkspacePanel(state) && options?.dismissOverlays) {
      dismissWorkspaceOverlays(state)
    }
    return
  }
  const previousActive = readPreviousActive(state)
  const activated = createdTabIds
    ? // Why the host: re-revealing the active workspace by id alone clears its selected twin.
      state.setActiveWorktree(
        worktreeId,
        getActiveWorkspaceExecutionHostId(state, worktreeId) ?? undefined,
        { createdTabIds }
      )
    : reselectWorkspaceKeepingHost(state, worktreeId)
  if (activated === false) {
    return
  }
  state.setActiveView('terminal')
  if (options?.dismissOverlays) {
    dismissWorkspaceOverlays(state)
  }
  markVisited(state, worktreeId, previousActive)
  if (!state.isNavigatingHistory) {
    state.recordWorktreeVisit(worktreeId)
  }
  state.revealWorktreeInSidebar(worktreeId)
}

/** Makes a workspace's surface current without a view switch, visit, history entry or sidebar scroll. */
export function selectWorkspaceSurface(
  state: FloatingPanelState &
    Pick<AppState, 'setActiveWorktree' | 'activeWorktreeId' | 'activeWorkspaceExecutionHostId'>,
  worktreeId: string
): void {
  if (isFloatingWorkspaceId(worktreeId)) {
    revealFloatingWorkspacePanel(state)
    return
  }
  reselectWorkspaceKeepingHost(state, worktreeId)
}
