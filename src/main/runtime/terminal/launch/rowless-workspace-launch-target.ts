import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { isFloatingWorkspaceSelector } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { isEphemeralSetupTerminalWorktreeId } from '../../../../shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
import type { ResolvedTerminalWorkspaceLaunchTarget } from './terminal-workspace-launch-target'

/** Floating and setup terminals have no workspace row: both launch in the floating directory (#6789), the setup id kept as its own workspace key so pane records stay where the tab lives. */
export async function rowlessWorkspaceLaunchTarget(
  selector: string,
  resolveFloatingPath: () => Promise<string>
): Promise<ResolvedTerminalWorkspaceLaunchTarget | null> {
  const workspaceId = (selector.startsWith('id:') ? selector.slice(3) : selector).trim()
  const rowless =
    workspaceId === FLOATING_TERMINAL_WORKTREE_ID || isEphemeralSetupTerminalWorktreeId(workspaceId)
  if (!rowless && !isFloatingWorkspaceSelector(selector)) {
    return null
  }
  return {
    scope: {
      id: isFloatingWorkspaceSelector(selector) ? FLOATING_TERMINAL_WORKTREE_ID : workspaceId,
      path: await resolveFloatingPath(),
      connectionId: null,
      repo: null,
      folderWorkspace: null
    },
    managedWorktree: null
  }
}
