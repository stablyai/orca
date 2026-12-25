import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { createFolderWorktree } from '../../workspaces/catalog/repo-worktrees'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  FOLDER_WORKSPACE_INSTANCE_SEPARATOR,
  getRepoMainWorktreeId
} from '../../../shared/worktree/id'
import { mergeWorktree } from '../../workspaces/catalog/worktree-metadata-merge'
import { getRepoOwnedWorktreeMeta } from '../../workspaces/catalog/worktree-metadata-ownership'

export function listWorkspaceCleanupFolderWorkspaces(
  store: RuntimeStore,
  repo: Repo,
  repoOwnerCount: number
): Worktree[] {
  const rootId = getRepoMainWorktreeId(repo)
  const instancePrefix = `${rootId}${FOLDER_WORKSPACE_INSTANCE_SEPARATOR}`
  const allMeta: Readonly<Record<string, WorktreeMeta>> = store.getAllWorktreeMeta()
  const worktreeIds = [
    rootId,
    ...Object.keys(allMeta).filter(
      (worktreeId) =>
        worktreeId.startsWith(instancePrefix) &&
        getRepoOwnedWorktreeMeta(repo, worktreeId, allMeta, repoOwnerCount) !== undefined
    )
  ]
  const folderWorktree = createFolderWorktree(repo)

  return worktreeIds.map((worktreeId) => ({
    ...mergeWorktree(
      repo.id,
      folderWorktree,
      getRepoOwnedWorktreeMeta(repo, worktreeId, allMeta, repoOwnerCount),
      repo.displayName
    ),
    id: worktreeId,
    isMainWorktree: worktreeId === rootId
  }))
}
