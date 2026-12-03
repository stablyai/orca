import type { TaskPageSearchActionsModel } from './use-task-page-search-actions'
import { useCallback } from 'react'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import { useAppStore } from '@/store'
import { getWorkItemRepo } from '@/lib/work-items/work-item-repo-row'
import { findGithubWorkItemWorkspaceAttachment } from '@/lib/work-items/github/github-work-item-workspace-attachment'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  getGitHubWorkItemWorkspaceSeed,
  getGitLabWorkItemWorkspaceSeed
} from './task-page-source-context'
import { getTaskPageRepoSourceContext } from '../../lib/work-items/task-repo-source-context'
import { getRepoWorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
type TaskPageWorkspaceActionsInput = Pick<TaskPageSearchActionsModel, 'repos' | 'openModal'>

export function useTaskPageWorkspaceActions<Model extends TaskPageWorkspaceActionsInput>(
  model: Model
) {
  const { repos, openModal } = model
  const openComposerForItem = useCallback(
    (item: GitHubWorkItem, description?: string): void => {
      const repo = getWorkItemRepo(repos, item)
      const linkedWorkItem: LinkedWorkItemSummary = {
        provider: 'github',
        type: item.type,
        number: item.number,
        title: item.title,
        url: item.url,
        ...(item.repoId
          ? {
              repoId: item.repoId
            }
          : {})
      }
      openModal('new-workspace-composer', {
        linkedWorkItem,
        taskOrigin: { url: item.url, description },
        initialGitHubWorkItem: item,
        taskSourceContext: getTaskPageRepoSourceContext(repo, 'github'),
        prefilledName: getGitHubWorkItemWorkspaceSeed(item),
        initialRepoId: item.repoId,
        initialWorkspaceTarget: repo
          ? getRepoWorkspaceCreationTargetHint(repo, useAppStore.getState().projectHostSetups)
          : undefined,
        enableIssueAutomation: item.type === 'issue',
        telemetrySource: 'sidebar'
      })
    },
    [openModal, repos]
  )
  const handleUseWorkItem = useCallback(
    (item: GitHubWorkItem, description?: string): void => {
      useAppStore.getState().recordFeatureInteraction('github-tasks')
      openComposerForItem(item, description)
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
      const result = activateAndRevealWorktree(currentAttached.id, {
        navigationIntent: 'user-open'
      })
      if (result === false) {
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
    (item: GitLabWorkItem, description?: string): void => {
      const repo = getWorkItemRepo(repos, item)
      const linkedWorkItem: LinkedWorkItemSummary = {
        provider: 'gitlab',
        type: item.type,
        number: item.number,
        title: item.title,
        url: item.url,
        ...(item.repoId
          ? {
              repoId: item.repoId
            }
          : {})
      }
      openModal('new-workspace-composer', {
        linkedWorkItem,
        taskOrigin: { url: item.url, description },
        taskSourceContext: getTaskPageRepoSourceContext(repo, 'gitlab', item.projectRef),
        prefilledName: getGitLabWorkItemWorkspaceSeed(item),
        initialRepoId: item.repoId,
        initialWorkspaceTarget: repo
          ? getRepoWorkspaceCreationTargetHint(repo, useAppStore.getState().projectHostSetups)
          : undefined,
        telemetrySource: 'sidebar'
      })
    },
    [openModal, repos]
  )
  const handleUseGitLabItem = useCallback(
    (item: GitLabWorkItem, description?: string): void => {
      useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
      openComposerForGitLabItem(item, description)
    },
    [openComposerForGitLabItem]
  )
  const nextModel = model as typeof model & {
    openComposerForItem: typeof openComposerForItem
    handleUseWorkItem: typeof handleUseWorkItem
    handleOpenOrUseGitHubWorkItem: typeof handleOpenOrUseGitHubWorkItem
    openComposerForGitLabItem: typeof openComposerForGitLabItem
    handleUseGitLabItem: typeof handleUseGitLabItem
  }
  nextModel.openComposerForItem = openComposerForItem
  nextModel.handleUseWorkItem = handleUseWorkItem
  nextModel.handleOpenOrUseGitHubWorkItem = handleOpenOrUseGitHubWorkItem
  nextModel.openComposerForGitLabItem = openComposerForGitLabItem
  nextModel.handleUseGitLabItem = handleUseGitLabItem
  return nextModel
}
export type TaskPageWorkspaceActionsModel = ReturnType<
  typeof useTaskPageWorkspaceActions<TaskPageSearchActionsModel>
>
