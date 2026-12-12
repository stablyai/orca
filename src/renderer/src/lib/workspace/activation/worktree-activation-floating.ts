import { revealFloatingWorkspacePanel } from '../../../components/floating-terminal/workspace/floating-workspace-panel-reveal'
import { signalWorkspaceActivation } from './workspace-activation-signal'
import type { WorkspaceActivationOutcome } from './worktree-activation-outcome'
import type { useAppStore } from '@/store/index'

/** Opens the floating workspace, which owns a separate panel and never the main window's selection. */
export function openFloatingWorkspace(
  state: ReturnType<typeof useAppStore.getState>
): WorkspaceActivationOutcome {
  if (revealFloatingWorkspacePanel(state)) {
    signalWorkspaceActivation()
  }
  return { opened: { primaryTabId: null } }
}
