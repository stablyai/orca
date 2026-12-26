import type { Repo } from '../../../../shared/repository/repo-types'
import type { DetectedWorktree } from '../../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { Store } from '../../../persistence/loading-store/store'
import {
  areWorktreePathsEqual,
  gitListingDrivePathSpelling
} from '../../../git/worktrees/catalog/worktree-path-comparison'
import { mergeWorktree } from '../../../workspaces/catalog/worktree-metadata-merge'
import { buildDisconnectedDetectedWorktrees } from './folder-workspace-catalog'
import {
  createSshWorktreeMetaIndexForRepo,
  listDisconnectedSshWorktrees
} from './ssh-worktree-fallback'

/** Stored rows while the project is unavailable, including the registered main checkout. */
export function listUnavailableLocalWorktrees(
  store: Store,
  repo: Repo,
  allMeta: Record<string, WorktreeMeta> | undefined
): DetectedWorktree[] {
  const known = listDisconnectedSshWorktrees(
    store,
    repo,
    createSshWorktreeMetaIndexForRepo(allMeta ?? {}, repo.id)
  )
  const worktrees = known.some((worktree) => areWorktreePathsEqual(worktree.path, repo.path))
    ? known
    : [
        mergeWorktree(
          repo.id,
          {
            // Spelled as a listing would: Git's `C:/`, or repo.path for an upgraded folder.
            path: repo.folderUpgradeGitRootPath
              ? repo.path
              : gitListingDrivePathSpelling(repo.path),
            head: '',
            branch: '',
            isBare: false,
            isMainWorktree: true
          },
          undefined,
          repo.displayName
        ),
        ...known
      ]
  return buildDisconnectedDetectedWorktrees(store, repo, worktrees, { hostMeta: allMeta ?? {} })
}
