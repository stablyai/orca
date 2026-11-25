import { runOrRestartPrimaryRunAction } from '@/lib/run-actions/run-action-events'
import type { KeybindingActionId } from '../../../../shared/keybindings/types'

/** `workspace.run`: starts the active workspace's primary run action, or restarts it if running.
 *  Only from the workspace chrome, not while the floating workspace has focus. */
export function createWorkspaceRunShortcutHandler(
  state: { workspaceChromeActive: boolean; activeWorktreeId: string | null },
  floatingWorkspaceFocused: boolean,
  claim: (actionId: KeybindingActionId, run: () => void) => boolean
): () => boolean {
  return () => {
    const { workspaceChromeActive, activeWorktreeId } = state
    if (!workspaceChromeActive || floatingWorkspaceFocused || !activeWorktreeId) {
      return false
    }
    return claim('workspace.run', () => {
      void runOrRestartPrimaryRunAction(activeWorktreeId)
    })
  }
}
