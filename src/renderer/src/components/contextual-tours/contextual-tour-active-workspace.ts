import { useAppStore } from '@/store/index'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { repoOwnsWorktreeHost } from '@/store/repos/repo-host-identity'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import { projectGroupIdFromRepoId } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'

export function isTourWorkspaceFolder(
  element: Element,
  activeWorkspaceIsFolder?: boolean
): boolean {
  const composerKind = element
    .closest('[data-workspace-composer-kind]')
    ?.getAttribute('data-workspace-composer-kind')
  return (
    composerKind === 'folder' ||
    (composerKind !== 'git' && (activeWorkspaceIsFolder ?? isActiveWorkspaceFolder()))
  )
}

function isActiveWorkspaceFolder(): boolean {
  const state = useAppStore.getState()
  if (
    state.activeWorkspaceKey &&
    physicalWorkspaceOf(state.activeWorkspaceKey).startsWith('folder:')
  ) {
    return true
  }
  const activeWorktreeId = state.activeWorktreeId
  if (!activeWorktreeId) {
    return false
  }
  if (physicalWorkspaceOf(activeWorktreeId).startsWith('folder:')) {
    return true
  }
  const worktree = selectKnownWorktreeById(state, activeWorktreeId)
  if (!worktree) {
    return false
  }
  if (projectGroupIdFromRepoId(worktree.repoId) !== null) {
    return true
  }
  const repo = getIndexedReposById(state.repos, worktree.repoId).find((entry) =>
    repoOwnsWorktreeHost(entry, worktree)
  )
  return Boolean(repo && isFolderRepo(repo))
}
