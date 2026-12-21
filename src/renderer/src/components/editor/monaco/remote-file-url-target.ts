import { resolveQualifiedIndexedFolderWorkspace } from '@/store/folder-workspaces/folder-workspace-record-index'
import { getSelectedFolderTwinHostId } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import { getRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { findFirstIndexedWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  resolveGitBlameTarget,
  type GitBlameTarget,
  type GitFileOwner
} from '../blame/git-blame-target'

/** Which repo, path and host a file's remote URL comes from; null when none can be named. */
export function resolveRemoteFileUrlTarget(
  state: AppState,
  file: GitFileOwner,
  // Why: a conflict overview borrows a tab but shows Git's own path for the file.
  shownRelativePath: string
): GitBlameTarget | null {
  // Why: a folder workspace is not a repo; the file belongs to a repo inside it, as for blame.
  const scope = parseWorkspaceKey(file.worktreeId)
  if (scope?.type === 'folder') {
    const host = getSelectedFolderTwinHostId(state, file.worktreeId)
    if (host) {
      const selected = resolveQualifiedIndexedFolderWorkspace(state, scope.folderWorkspaceId, host)
      if (selected.kind !== 'selected') {
        return null
      }
      // Folder and repo paths can both repeat across hosts. Scope both before matching paths.
      return resolveGitBlameTarget(
        {
          ...state,
          folderWorkspaces: selectFolderWorkspaces(state).filter(
            (row) => row === selected.value.workspace
          ),
          repos: state.repos.filter((repo) => getRepoExecutionHostId(repo) === host)
        },
        file
      )
    }
    return resolveGitBlameTarget(state, file)
  }
  const worktree = findFirstIndexedWorktree(selectWorktreesByRepo(state), file.worktreeId)
  if (!worktree) {
    return null
  }
  const target = getRuntimeTargetForFileOwner(state, file.worktreeId, file.runtimeEnvironmentId)
  if (!target) {
    return null
  }
  return {
    git: {
      target,
      worktreeId: file.worktreeId,
      worktreePath: worktree.path,
      connectionId: getConnectionIdFromState(state, file.worktreeId) ?? undefined
    },
    relativePath: shownRelativePath
  }
}
