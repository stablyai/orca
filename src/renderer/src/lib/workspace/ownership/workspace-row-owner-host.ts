import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import type { AppState } from '../../../store/types'
import { selectFolderWorkspaceCopies } from '@/store/workspaces/catalog/folder-workspace-record-index'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'

export const workspaceRowOwnerKeys = ['folderWorkspaces', 'projectGroups', 'repos'] as const

// Direct scans beat even a warm index for small catalogs.
const MIN_INDEXED_ROWS = 8

/**
 * The host that owns a workspace's own row; null while that row is unknown. Unlike
 * `getKnownExecutionHostIdForWorktree`, never falls back to the focused runtime, so local work is
 * never read as a WSL host's and cannot boot its distro.
 */
export function workspaceOwnerHostId(
  state: Pick<AppState, (typeof workspaceRowOwnerKeys)[number]>,
  workspaceId: string,
  hostId?: ExecutionHostId
): ExecutionHostId | null {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    const folders = selectFolderWorkspaces(state)
    const workspace = hostId
      ? (folders.length < MIN_INDEXED_ROWS
          ? folders
          : selectFolderWorkspaceCopies(state, scope.folderWorkspaceId)
        ).find(
          (entry) =>
            entry.id === scope.folderWorkspaceId &&
            getFolderWorkspaceHostId(entry, state.projectGroups) === hostId
        )
      : folders.length < MIN_INDEXED_ROWS
        ? folders.find(({ id }) => id === scope.folderWorkspaceId)
        : selectFolderWorkspaceCopies(state, scope.folderWorkspaceId)[0]
    return workspace ? getFolderWorkspaceHostId(workspace, state.projectGroups) : null
  }
  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : workspaceId
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const repos = state.repos
  // Keep the first catalog row when multiple hosts share a repo id and no host is named.
  const repo = hostId
    ? (repos.length < MIN_INDEXED_ROWS ? repos : getIndexedReposById(repos, repoId)).find(
        (entry) => entry.id === repoId && getRepoExecutionHostId(entry) === hostId
      )
    : repos.length < MIN_INDEXED_ROWS
      ? repos.find(({ id }) => id === repoId)
      : getIndexedReposById(repos, repoId)[0]
  return repo ? getRepoExecutionHostId(repo) : null
}
