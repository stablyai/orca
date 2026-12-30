import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { createFolderWorktree } from '../../catalog/repo-worktrees'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { getRepoMainWorktreeId } from '#shared/worktree/id'
import { readFolderWorkspaceListing } from '../../catalog/folder-workspace-listing'
import { mergeWorktree } from '../../catalog/worktree-metadata-merge'
import { getRepoOwnedWorktreeMeta } from '../../catalog/worktree-metadata-ownership'

export function listWorkspaceCleanupFolderWorkspaces(
  store: RuntimeStore,
  repo: Repo,
  repoOwnerCount: number
): Worktree[] {
  const rootId = getRepoMainWorktreeId(repo)
  const { ids, metadata } = readFolderWorkspaceListing(store, repo, repoOwnerCount)
  const folderWorktree = createFolderWorktree(repo)

  return ids.map((worktreeId) => {
    const meta = getRepoOwnedWorktreeMeta(repo, worktreeId, metadata, repoOwnerCount)
    const isMainWorktree = worktreeId === rootId
    const taskFolderBranch =
      meta?.taskFolderMembers?.find((member) => member.kind === 'git' && member.branch)?.branch ??
      ''
    const git = {
      ...folderWorktree,
      path: !isMainWorktree && meta?.taskFolderRoot ? meta.taskFolderRoot : folderWorktree.path,
      branch: isMainWorktree ? '' : taskFolderBranch,
      isMainWorktree
    }
    return {
      ...mergeWorktree(repo.id, git, meta, repo.displayName),
      id: worktreeId,
      isMainWorktree
    }
  })
}
