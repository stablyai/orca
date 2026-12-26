import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'

/** Whole workspaces this window is giving to another one, from main's ask until the move ends. */
export const releasingWorkspacesByTransferId = new Map<string, Set<WorkspaceIdentity>>()

export function isWorkspaceReleasingInThisWindow(workspace: WorkspaceIdentity): boolean {
  for (const workspaces of releasingWorkspacesByTransferId.values()) {
    if (workspaces.has(workspace)) {
      return true
    }
  }
  return false
}
