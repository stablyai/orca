import type { AppState } from '@/store/types'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { revealFloatingWorkspacePanel } from '../../../components/floating-terminal/workspace/floating-workspace-panel-reveal'
import { markVisited, readPreviousActive } from './worktree-activation-visit'
import {
  getActiveWorkspaceExecutionHostId,
  reselectWorkspaceKeepingHost
} from '../ownership/active-workspace-host'
import { routeWorkspaceSelectionToOwner } from '../ownership/window-ownership-client'

type FloatingPanelState = Pick<
  AppState,
  'settings' | 'updateSettings' | 'floatingWorkspacePanelOpen'
>

/** Reveal floating workspaces in their panel (main selection would blank it); others become visited main selection. createdTabIds protects requested empty groups from activation pruning. */
export function revealWorkspaceSurface(
  state: FloatingPanelState &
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
  createdTabIds?: readonly string[]
): void {
  if (isFloatingWorkspaceId(worktreeId)) {
    revealFloatingWorkspacePanel(state)
    return
  }
  if (
    routeWorkspaceSelectionToOwner(worktreeId, getActiveWorkspaceExecutionHostId(state, worktreeId))
  ) {
    return
  }
  const previousActive = readPreviousActive(state)
  state.setActiveView('terminal')
  if (createdTabIds) {
    // Why the host: re-revealing the active workspace by id alone clears its selected twin.
    state.setActiveWorktree(
      worktreeId,
      getActiveWorkspaceExecutionHostId(state, worktreeId) ?? undefined,
      { createdTabIds }
    )
  } else {
    reselectWorkspaceKeepingHost(state, worktreeId)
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
  if (
    routeWorkspaceSelectionToOwner(worktreeId, getActiveWorkspaceExecutionHostId(state, worktreeId))
  ) {
    return
  }
  reselectWorkspaceKeepingHost(state, worktreeId)
}
