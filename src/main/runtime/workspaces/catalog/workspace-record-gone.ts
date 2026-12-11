import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  folderCatalogOf,
  resolveKeyedFolderWorkspace,
  WORKSPACE_SELECTOR_NOT_FOUND
} from './workspace-selector-candidates'

/** Whether Orca's saved catalog no longer has this workspace, read from the store without a scan.
 *  An unreachable SSH or paired host keeps its saved rows, so its workspaces never read gone. */
export function workspaceRecordGone(
  store: Pick<
    RuntimeStore,
    | 'getRepos'
    | 'getFolderWorkspaces'
    | 'getProjectGroups'
    | 'getWorktreeMeta'
    | 'getWorktreeMetaForHost'
  >,
  workspaceId: string,
  hostId: ExecutionHostId
): boolean {
  if (isFloatingWorkspaceId(workspaceId)) {
    return false
  }
  if (parseWorkspaceKey(workspaceId)?.type === 'folder') {
    try {
      resolveKeyedFolderWorkspace(folderCatalogOf(store), workspaceId)
      return false
    } catch (error) {
      return error instanceof Error && error.message === WORKSPACE_SELECTOR_NOT_FOUND
    }
  }
  const repoId = splitWorktreeId(workspaceId)?.repoId
  if (repoId === undefined) {
    return false
  }
  const repos = store.getRepos().filter((repo) => repo.id === repoId)
  if (repos.some(isFolderRepo)) {
    return false
  }
  // Every listed checkout is stamped with metadata, and removing one from Orca removes it.
  return (
    repos.length === 0 ||
    (store.getWorktreeMeta(workspaceId) === undefined &&
      readWorktreeMetaForHost(store, workspaceId, hostId) === undefined)
  )
}
