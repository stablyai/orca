import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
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

/** Reveal floating workspaces in their panel (main selection would blank it); others become visited main selection. createdTabIds protects requested empty groups from activation pruning. executionHostId names the host that owns `worktreeId` when the caller opens the same workspace id on another host. */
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
  executionHostId?: ExecutionHostId
): void {
  if (isFloatingWorkspaceId(worktreeId)) {
    revealFloatingWorkspacePanel(state)
    return
  }
  const previousActive = readPreviousActive(state)
  state.setActiveView('terminal')
  const nextHostId = executionHostId ?? getActiveWorkspaceExecutionHostId(state, worktreeId)
  if (createdTabIds) {
    // Why the host: re-revealing the active workspace by id alone clears its selected twin.
    state.setActiveWorktree(worktreeId, nextHostId ?? undefined, { createdTabIds })
  } else if (nextHostId) {
    state.setActiveWorktree(worktreeId, nextHostId)
  } else {
    reselectWorkspaceKeepingHost(state, worktreeId)
  }
  // Stamp only after the selection moves: the opened workspace's visit belongs to the host being
  // opened, and recency resolves the active host from that selection.
  markVisited(state, worktreeId, previousActive, nextHostId ?? undefined)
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
