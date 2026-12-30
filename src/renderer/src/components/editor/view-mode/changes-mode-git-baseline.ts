import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { findTaskFolderGitMemberForPath } from '../../../../../shared/project/task-folder/task-folder-git-member-path'
import { isFolderGitMarkerMissing } from './folder-git-marker'

/** A plain folder project has no Git baseline, so Changes would mark every line as added. */
export function fileHasGitBaseline(state: AppState, file: OpenFile): boolean {
  return repoFileHasGitBaseline(state, file) && !isFolderGitMarkerMissing(state, file)
}

export function repoFileHasGitBaseline(
  state: AppState,
  file: Pick<OpenFile, 'worktreeId' | 'filePath'>
): boolean {
  const worktree = findWorktreeById(state, file.worktreeId)
  const repo = worktree ? getIndexedRepoMap(state.repos).get(worktree.repoId) : undefined
  if (!worktree || !repo || !isFolderRepo(repo)) {
    return true
  }
  return findTaskFolderGitMemberForPath(worktree.taskFolderMembers, file.filePath) !== null
}
