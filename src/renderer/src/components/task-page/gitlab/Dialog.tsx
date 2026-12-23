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
    setGitlabItemsChangedNonce
  } = model
  const refreshList = useCallback(
    () => setGitlabItemsChangedNonce((nonce) => nonce + 1),
    [setGitlabItemsChangedNonce]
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
