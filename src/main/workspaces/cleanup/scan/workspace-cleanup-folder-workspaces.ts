import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { readFolderWorkspaceListing } from '../../catalog/folder-workspace-listing'
import { mergeFolderWorkspace } from '../../catalog/folder-workspace-model'
import { getRepoOwnedWorktreeMeta } from '../../catalog/worktree-metadata-ownership'

/** Project folder workspaces the way the sidebar does, so Task Folder rows keep their own root and branch. */
export function listWorkspaceCleanupFolderWorkspaces(
  store: RuntimeStore,
  repo: Repo,
  repoOwnerCount: number
): Worktree[] {
  const { ids, metadata } = readFolderWorkspaceListing(store, repo, repoOwnerCount)
  return ids.map((worktreeId) =>
    mergeFolderWorkspace(
      repo,
      worktreeId,
      getRepoOwnedWorktreeMeta(repo, worktreeId, metadata, repoOwnerCount) ??
        mergeWorktreeMetaForWrite(undefined, { displayName: repo.displayName })
    )
  )
}
