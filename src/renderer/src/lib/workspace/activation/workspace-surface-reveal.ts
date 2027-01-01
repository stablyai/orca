import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { revealFloatingWorkspacePanel } from '@/store/workspaces/floating/floating-workspace-panel-reveal'
import { markVisited, readPreviousActive } from './worktree-activation-visit'
import {
  getActiveWorkspaceExecutionHostId,
  reselectWorkspaceKeepingHost
} from '../ownership/active-workspace-host'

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
  createdTabIds?: readonly string[],
  /** The copy to open when its ID repeats across hosts; without it the selected one is kept. */
  executionHostId?: ExecutionHostId
): void {
  if (isFloatingWorkspaceId(worktreeId)) {
    revealFloatingWorkspacePanel(state)
    return
  }
  const previousActive = readPreviousActive(state)
  const activated =
    createdTabIds || executionHostId
      ? // Why the host: re-revealing the active workspace by id alone clears its selected twin.
        state.setActiveWorktree(
          worktreeId,
          executionHostId ?? getActiveWorkspaceExecutionHostId(state, worktreeId) ?? undefined,
          createdTabIds && { createdTabIds }
        )
      : reselectWorkspaceKeepingHost(state, worktreeId)
  if (activated === false) {
    return
  }
  state.setActiveView('terminal')
  markVisited(state, worktreeId, previousActive, executionHostId)
  if (!state.isNavigatingHistory) {
    state.recordWorktreeVisit(
      worktreeId,
      executionHostId ?? getActiveWorkspaceExecutionHostId(state, worktreeId) ?? undefined
    )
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
