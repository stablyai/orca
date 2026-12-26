import type { TaskPageGroups } from '../task-page-groups'
import { useCallback, useMemo } from 'react'
import GitLabItemDialog from '@/components/gitlab-item-dialog/GitLabItemDialog'
import {
  buildGitLabWorkItemWorkspaceIndex,
  findGitLabWorkItemWorkspace
} from '@/lib/work-items/gitlab/gitlab-work-item-workspace-attachment'
import { getWorkItemRepo } from '@/lib/work-items/work-item-repo-row'
import { folderWorkspaceToWorktree } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
export function TaskPageGitLabDialog({
  groups
}: {
  groups: Pick<TaskPageGroups, 'repoCatalog' | 'gitlabPage' | 'codeHostDetail' | 'workspaceActions'>
}): React.JSX.Element | null {
  const { gitlabDialogItem, setGitlabReloads } = groups.gitlabPage
  const { closeGitLabDialog, gitlabDialogRepo, gitlabDialogSourceContext } = groups.codeHostDetail
  const { repos, allWorktrees, folderWorkspaces } = groups.repoCatalog
  const { handleOpenOrUseGitLabItem } = groups.workspaceActions
  const hasAttachedWorkspace = useMemo(
    () =>
      gitlabDialogItem !== null &&
      findGitLabWorkItemWorkspace(
        buildGitLabWorkItemWorkspaceIndex([
          ...allWorktrees,
          ...folderWorkspaces.map(folderWorkspaceToWorktree)
        ]),
        gitlabDialogItem,
        getWorkItemRepo(repos, gitlabDialogItem)
      ) !== null,
    [allWorktrees, folderWorkspaces, gitlabDialogItem, repos]
  )
  const repoId =
    gitlabDialogItem?.repoId ?? gitlabDialogSourceContext?.repoId ?? gitlabDialogRepo?.id
  const refreshList = useCallback(
    () =>
      setGitlabReloads((n) => {
        const itemsChanged = n.itemsChanged + 1
        const changedRepos = new Map(n.changedRepos)
        if (repoId) {
          changedRepos.set(repoId, itemsChanged)
        }
        return { ...n, itemsChanged, changedRepos }
      }),
    [setGitlabReloads, repoId]
  )
  return (
    <GitLabItemDialog
      item={gitlabDialogItem}
      // Use the clicked item’s repo because GitLab results can span multiple repos.
      repoPath={gitlabDialogRepo?.path ?? null}
      repoId={gitlabDialogItem?.repoId ?? null}
      sourceContext={gitlabDialogSourceContext}
      hasAttachedWorkspace={hasAttachedWorkspace}
      onOpenOrCreateWorkspace={(item) => {
        closeGitLabDialog()
        handleOpenOrUseGitLabItem(item)
      }}
      onClose={closeGitLabDialog}
      onItemChanged={refreshList}
    />
  )
}
