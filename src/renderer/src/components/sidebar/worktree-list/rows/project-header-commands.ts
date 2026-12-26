import { appStoreActions } from '@/store/actions'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'

export const handleOpenRepoSettings = (repo: Repo, sectionId?: string): void => {
  appStoreActions.openSettingsTarget({
    pane: 'repo',
    repoId: repo.id,
    hostId: getRepoExecutionHostId(repo),
    ...(sectionId ? { sectionId } : {})
  })
  appStoreActions.openSettingsPage()
}

export const handleOpenWorktreeVisibility = (repo: Repo): void => {
  appStoreActions.openModal('worktree-visibility', {
    repoId: repo.id,
    hostId: getRepoExecutionHostId(repo)
  })
}

export const handleRemoveProject = (repo: Repo): void => {
  appStoreActions.openModal('confirm-remove-folder', {
    repoId: repo.id,
    displayName: repo.displayName,
    hostId: getRepoExecutionHostId(repo)
  })
}
