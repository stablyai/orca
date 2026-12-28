import type { TaskPageGroups } from './task-page-groups'
import { appStoreActions } from '@/store/actions'
import { useCallback } from 'react'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import { useAppStore } from '@/store'
import { findGithubWorkItemWorkspaceAttachment } from '@/lib/work-items/github/github-work-item-workspace-attachment'
import { activateAndRevealWorktreeWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { workspaceNavigationRequested } from '@/lib/workspace/activation/worktree-activation-outcome'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  openComposerForGitHubWorkItem,
  openComposerForGitLabWorkItem
} from './work-item-workspace-composer'

export function useTaskPageWorkspaceActions(groups: Pick<TaskPageGroups, 'repoCatalog'>) {
  const { repos } = groups.repoCatalog
  const { openModal } = appStoreActions
  const openComposerForItem = useCallback(
    (item: GitHubWorkItem): void => openComposerForGitHubWorkItem(repos, openModal, item),
    [openModal, repos]
  )
  const handleUseWorkItem = useCallback(
    (item: GitHubWorkItem): void => {
      useAppStore.getState().recordFeatureInteraction('github-tasks')
      openComposerForItem(item)
    },
    [openComposerForItem]
  )
  const handleOpenOrUseGitHubWorkItem = useCallback(
    (item: GitHubWorkItem): void => {
      const currentAttached = findGithubWorkItemWorkspaceAttachment(
        useAppStore.getState().allWorktrees(),
        item.repoId,
        item.type,
        item.number,
        item.url
      )
      if (!currentAttached) {
        handleUseWorkItem(item)
        return
      }
      const result = activateAndRevealWorktreeWithOutcome(currentAttached.id, {
        navigationIntent: 'user-open'
      })
      if (!workspaceNavigationRequested(result)) {
        toast.error(
          item.type === 'pr'
            ? translate(
                'auto.components.TaskPage.534a9c6017',
                'Unable to open the workspace attached to this pull request.'
              )
            : translate(
                'auto.components.TaskPage.585dba2989',
                'Unable to open the workspace attached to this issue.'
              )
        )
        return
      }
      useAppStore.getState().recordFeatureInteraction('github-tasks')
    },
    [handleUseWorkItem]
  )
  const openComposerForGitLabItem = useCallback(
    (item: GitLabWorkItem): void => openComposerForGitLabWorkItem(repos, openModal, item),
    [openModal, repos]
  )
  const handleUseGitLabItem = useCallback(
    (item: GitLabWorkItem): void => {
      useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
      openComposerForGitLabItem(item)
    },
    [openComposerForGitLabItem]
  )
  return { handleUseWorkItem, handleOpenOrUseGitHubWorkItem, handleUseGitLabItem }
}
