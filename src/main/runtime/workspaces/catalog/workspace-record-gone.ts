import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { folderIdOfSelector } from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeId, worktreeIdentityKey } from '../../../../shared/worktree/id'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

/** Whether Orca's saved catalog no longer has this workspace, read from the store without a scan.
 *  An unreachable SSH or paired host keeps its saved rows, so its workspaces never read gone. */
export function workspaceRecordGone(
  store: Pick<
    RuntimeStore,
    | 'getRepos'
    | 'getFolderWorkspace'
    | 'getWorktreeMeta'
    | 'getWorktreeMetaForHost'
    | 'getAllWorktreeMeta'
  >,
  workspaceId: string,
  hostId: ExecutionHostId
): boolean {
  if (isFloatingWorkspaceId(workspaceId)) {
    return false
  }
  const folderId = folderIdOfSelector(workspaceId)
  if (folderId !== undefined) {
    return (
      store.getFolderWorkspace !== undefined && store.getFolderWorkspace(folderId) === undefined
    )
  }
  const repoId = splitWorktreeId(workspaceId)?.repoId
  if (repoId === undefined) {
    return false
  }
  const repos = store.getRepos().filter((repo) => repo.id === repoId)
  // A repo on several hosts doesn't stamp every checkout, so missing metadata proves nothing there.
  if (repos.length > 1 || repos.some(isFolderRepo)) {
    return false
  }
  if (repos.length === 0) {
    return true
  }
  // Every listed checkout is stamped with metadata, and removing one from Orca removes it.
  if (
    store.getWorktreeMeta(workspaceId) !== undefined ||
    readWorktreeMetaForHost(store, workspaceId, hostId) !== undefined
  ) {
    return false
  }
  const key = worktreeIdentityKey(workspaceId)
  return !Object.keys(store.getAllWorktreeMeta()).some((id) => worktreeIdentityKey(id) === key)
}
