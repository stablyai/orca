import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import {
  resolveLocalLaunchScopeRuntime,
  resolvePlainTerminalWorkspace,
  type LaunchScopeRuntimeStore
} from '../../workspaces/execution-host/local-project-runtime-resolution'
import {
  getLocalProjectWorktreeGitOptions,
  getWorktreeMirrorDistroForRuntime
} from '../../workspaces/execution-host/project-runtime-git-options'

/**
 * The distro a workspace's naming agent runs in, by its project runtime as commit messages
 * route (null: the host). Repair-required worktree runtimes throw rather than fall back to host.
 */
export function firstWorkGenerationWslDistro(
  store: LaunchScopeRuntimeStore,
  worktreeId: string
): string | null {
  if (parseWorkspaceKey(worktreeId)?.type === 'folder') {
    const workspace = resolvePlainTerminalWorkspace(store, worktreeId)
    if (!workspace || workspace.connectionId) {
      return null
    }
    const runtime = resolveLocalLaunchScopeRuntime(store, workspace)
    // A folder with no project runtime is placed by its path, as its terminals are.
    return runtime
      ? (getWorktreeMirrorDistroForRuntime(runtime) ?? null)
      : wslDistroForCommand(workspace.path)
  }
  const repo = store.getRepo?.(getRepoIdFromWorktreeId(worktreeId))
  // A repo on another host resolves no local runtime, so it gets no distro here.
  if (!repo) {
    return null
  }
  return getLocalProjectWorktreeGitOptions(store, repo).wslDistro ?? null
}
