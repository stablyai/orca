import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { resolveTerminalWorkspacePath } from '../../../../shared/shell/launch/terminal-startup-cwd'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'

export type SpawnWorkspaceRootLookup = {
  getFolderWorkspace: (folderWorkspaceId: string) => { folderPath: string } | undefined
  getRepo?: (repoId: string) => { path: string } | undefined
}

/** From main's own records, so a root cwd passes the agent guard only when it is the workspace itself. */
export function resolveSpawnWorkspaceRoot(
  worktreeId: string | undefined,
  store: SpawnWorkspaceRootLookup | undefined
): string | undefined {
  const workspacePath = resolveTerminalWorkspacePath(
    worktreeId,
    (folderWorkspaceId) => store?.getFolderWorkspace(folderWorkspaceId)?.folderPath
  )
  if (!workspacePath || !worktreeId) {
    return undefined
  }
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    return workspacePath
  }
  // A git id carries its path as text; trust it only when it is the checkout main registered.
  const repoId = splitWorktreeIdForFilesystem(
    scope?.type === 'worktree' ? scope.worktreeId : worktreeId
  )?.repoId
  const repoPath = repoId ? store?.getRepo?.(repoId)?.path : undefined
  return repoPath &&
    normalizeRuntimePathForComparison(repoPath) === normalizeRuntimePathForComparison(workspacePath)
    ? workspacePath
    : undefined
}
