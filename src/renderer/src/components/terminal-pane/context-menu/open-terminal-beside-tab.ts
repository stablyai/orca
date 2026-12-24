import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { openNewTerminalTabInWorkspace } from '@/store/terminals/tabs/creation/terminal-active-workspace-creation'
import { revealFloatingWorkspacePanel } from '@/components/floating-terminal/workspace/floating-workspace-panel-reveal'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'

/** Opens a new terminal where this tab lives; a new terminal's shell has Orca's agent functions. */
export function openTerminalBesideTab(terminalTabId: string): boolean {
  const state = useAppStore.getState()
  const tab = Object.values(state.unifiedTabsByWorktree)
    .flat()
    .find(
      (candidate) => candidate.contentType === 'terminal' && candidate.entityId === terminalTabId
    )
  if (!tab) {
    return false
  }
  if (tab.worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    if (!revealFloatingWorkspacePanel(state)) {
      return false
    }
    void openNewTerminalTabInWorkspace(useAppStore.getState, tab.worktreeId, tab.groupId)
    return true
  }
  // Why always: Activity can show this pane behind its own view even when its workspace is active.
  if (activateAndRevealWorkspace(tab.worktreeId) === false) {
    return false
  }
  void useAppStore.getState().openNewTerminalTabInActiveWorkspace(tab.groupId)
  return true
}
