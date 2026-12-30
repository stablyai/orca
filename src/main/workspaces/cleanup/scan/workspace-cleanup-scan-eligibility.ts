import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { getPersistedWorkspaceCleanupActivityAt } from '#shared/workspace-cleanup/workspace-cleanup'
import { isWorkspaceInactiveForCleanup } from './workspace-cleanup-candidate'
import { isCleanableFolderTaskWorkspace } from './workspace-cleanup-folder-task'

/** Preserve suggestion-only broad scans for older clients; full-list coverage requires explicit opt-in. */
export function shouldScanBroadWorkspaceCleanupWorktree(args: {
  includeAllWorkspaces: boolean
  repo?: Pick<Repo, 'kind' | 'path'>
  repoIsFolder: boolean
  worktree: Worktree
  scannedAt: number
}): boolean {
  const { includeAllWorkspaces, repo, repoIsFolder, worktree, scannedAt } = args
  if (includeAllWorkspaces) {
    return true
  }
  if (worktree.isMainWorktree) {
    return false
  }
  if (repoIsFolder && (!repo || !isCleanableFolderTaskWorkspace(repo, worktree))) {
    return false
  }
  // Use persisted stamps before the expensive filesystem activity refinement.
  return isWorkspaceInactiveForCleanup(
    {
      isArchived: worktree.isArchived,
      lastActivityAt: getPersistedWorkspaceCleanupActivityAt(worktree)
    },
    scannedAt
  )
}
