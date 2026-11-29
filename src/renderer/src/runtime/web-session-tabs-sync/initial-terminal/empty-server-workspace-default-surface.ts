import {
  emptyWorkspaceDefaultChatAwaitsDetection,
  loadEmptyWorkspaceDefaultChatDetection,
  openDefaultAgentChatInEmptyWorkspace
} from '@/lib/workspace/activation/initial-surface/empty-workspace-default-agent-chat'
import { holdEmptyWorkspaceDefaultSurfaceForLaunch } from '@/lib/workspace/activation/initial-surface/empty-workspace-default-surface-claims'
import {
  hasRecentWorkspaceSwitchWake,
  takeRecentWorkspaceSwitchWake
} from '@/lib/workspace/activation/workspace-switch-user-act'

// Both server seeders share one key so a single user open feeds only one of them.
const USER_OPEN_CONSUMER = 'empty-server-workspace-default-surface'

export function userOpenAwaitsServerWorkspaceSurface(worktreeId: string): boolean {
  return hasRecentWorkspaceSwitchWake(worktreeId, USER_OPEN_CONSUMER)
}

/** Opens the default chat for a user-opened empty server workspace, else its shell; true when a surface was requested. */
export async function seedEmptyServerWorkspaceSurface(
  worktreeId: string,
  opts: {
    userOpened: boolean
    /** Re-run after the detection wait: another seeder may have filled the workspace. */
    stillEmpty: () => boolean
    seedShell: () => Promise<boolean>
  }
): Promise<boolean> {
  if (opts.userOpened && emptyWorkspaceDefaultChatAwaitsDetection(worktreeId)) {
    const release = holdEmptyWorkspaceDefaultSurfaceForLaunch(worktreeId)
    try {
      await loadEmptyWorkspaceDefaultChatDetection(worktreeId)
    } finally {
      release()
    }
    if (!opts.stillEmpty()) {
      return false
    }
  }
  if (
    opts.userOpened &&
    openDefaultAgentChatInEmptyWorkspace(worktreeId, () => {
      void opts.seedShell()
      return true
    })
  ) {
    return true
  }
  return opts.seedShell()
}

export function takeServerWorkspaceUserOpen(worktreeId: string): boolean {
  return takeRecentWorkspaceSwitchWake(worktreeId, USER_OPEN_CONSUMER)
}
