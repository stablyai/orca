import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { gitLabRepoKey } from './gitlab-task-repo-selector'
import { useCallback } from 'react'
import type { TaskPageComposerActionsModel } from '../use-task-page-composer-actions'
import GitLabItemDialog from '@/components/gitlab-item-dialog/GitLabItemDialog'
export function TaskPageGitLabDialog({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element | null {
  const {
    gitlabDialogItem,
    closeGitLabDialog,
    gitlabDialogRepo,
    gitlabDialogSourceContext,
    handleUseGitLabItem,
    setGitlabReloads
  } = model
  const repoId =
    gitlabDialogItem?.repoId ?? gitlabDialogSourceContext?.repoId ?? gitlabDialogRepo?.id
  const host =
    gitlabDialogItem?.repoHostId ??
    gitlabDialogSourceContext?.hostId ??
    (gitlabDialogRepo && getRepoExecutionHostId(gitlabDialogRepo))
  const refreshList = useCallback(
    () =>
      setGitlabReloads((n) => {
        const itemsChanged = n.itemsChanged + 1
        const changedRepos = new Map(n.changedRepos)
        if (repoId && host) {
          changedRepos.set(gitLabRepoKey(repoId, host), itemsChanged)
        }
        return { ...n, itemsChanged, changedRepos }
      }),
    [setGitlabReloads, repoId, host]
  )
  return (
    <GitLabItemDialog
      item={gitlabDialogItem}
      // Use the clicked item’s repo because GitLab results can span multiple repos.
      repoPath={gitlabDialogRepo?.path ?? null}
      repoId={gitlabDialogItem?.repoId ?? null}
      sourceContext={gitlabDialogSourceContext}
      onCreateWorkspace={(item) => {
        closeGitLabDialog()
        handleUseGitLabItem(item)
      }}
      onClose={closeGitLabDialog}
      onItemChanged={refreshList}
    />
  )
}
