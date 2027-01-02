import type { TaskPageGroups } from './task-page-groups'
import { appStoreActions } from '@/store/actions'
import { useCallback } from 'react'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import { useAppStore } from '@/store'
import { getWorkItemRepo } from '@/lib/work-items/work-item-repo-row'
import { findGithubWorkItemWorkspaceAttachment } from '@/lib/work-items/github/github-work-item-workspace-attachment'
import {
  buildGitLabWorkItemWorkspaceIndex,
  findGitLabWorkItemWorkspace
} from '@/lib/work-items/gitlab/gitlab-work-item-workspace-attachment'
import {
  activateAndRevealWorkspaceWithOutcome,
  activateAndRevealWorktreeWithOutcome
} from '@/lib/workspace/activation/worktree-activation'
import { workspaceNavigationRequested } from '@/lib/workspace/activation/worktree-activation-outcome'
import { withWorkspaceActivityStamps } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { folderWorkspaceToWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  getGitHubWorkItemWorkspaceSeed,
  getGitLabWorkItemWorkspaceSeed
} from './task-page-source-context'
import { getTaskPageRepoSourceContext } from '../../lib/work-items/task-repo-source-context'
import { resolveGitHubWorkItemComposerStartTarget } from '@/lib/work-items/github/github-issue-start-target'
import { buildComposerHosts } from '@/lib/workspace/creation/new-workspace-composer-hosts'
export function useTaskPageWorkspaceActions(
  groups: Pick<TaskPageGroups, 'repoCatalog' | 'taskPage'>
) {
  const {
    repos,
    sshTargetLabels,
    sshConnectionStates,
    runtimeEnvironments,
    runtimeStatusByEnvironmentId
  } = groups.repoCatalog
  const { settings } = groups.taskPage
  const { openModal } = appStoreActions
  const openComposerForItem = useCallback(
    (item: GitHubWorkItem): void => {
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
      const actionableHostIds = new Set(
        buildComposerHosts(
          { repos, settings, sshTargetLabels, sshConnectionStates, runtimeEnvironments },
          runtimeStatusByEnvironmentId
        ).map((host) => host.id)
      )
      const startTarget = resolveGitHubWorkItemComposerStartTarget({
        item,
        repos,
        projectHostSetups: useAppStore.getState().projectHostSetups,
        settings,
        actionableHostIds
      })
      openModal('new-workspace-composer', {
        linkedWorkItem,
        initialGitHubWorkItem: item,
        taskSourceContext: getTaskPageRepoSourceContext(getWorkItemRepo(repos, item), 'github'),
        prefilledName: getGitHubWorkItemWorkspaceSeed(item),
        initialRepoId: startTarget.initialRepoId,
        ...(startTarget.initialWorkspaceTarget
          ? { initialWorkspaceTarget: startTarget.initialWorkspaceTarget }
          : {}),
        enableIssueAutomation: item.type === 'issue',
        telemetrySource: 'sidebar'
      })
    },
    [
      openModal,
      repos,
      runtimeEnvironments,
      runtimeStatusByEnvironmentId,
      settings,
      sshConnectionStates,
      sshTargetLabels
    ]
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
    (item: GitLabWorkItem): void => {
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
        taskSourceContext: getTaskPageRepoSourceContext(
          getWorkItemRepo(repos, item),
          'gitlab',
          item.projectRef
        ),
        prefilledName: getGitLabWorkItemWorkspaceSeed(item),
        initialRepoId: item.repoId,
        telemetrySource: 'sidebar'
      })
    },
    [openModal, repos]
  )
  const handleUseGitLabItem = useCallback(
    (item: GitLabWorkItem): void => {
      useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
      openComposerForGitLabItem(item)
    },
    [openComposerForGitLabItem]
  )
  const handleOpenOrUseGitLabItem = useCallback(
    (item: GitLabWorkItem): void => {
      const state = useAppStore.getState()
      const workspaces = withWorkspaceActivityStamps(
        [...state.allWorktrees(), ...selectFolderWorkspaces(state).map(folderWorkspaceToWorktree)],
        state
      )
      const attached = findGitLabWorkItemWorkspace(
        buildGitLabWorkItemWorkspaceIndex(workspaces),
        item,
        getWorkItemRepo(repos, item)
      )
      if (!attached) {
        handleUseGitLabItem(item)
        return
      }
      const outcome = activateAndRevealWorkspaceWithOutcome(attached.id, {
        navigationIntent: 'user-open',
        // Two paired servers can reach one SSH host, so its id alone is ambiguous.
        executionHostId: attached.runtimeOwnerEnvironmentId
          ? toRuntimeExecutionHostId(attached.runtimeOwnerEnvironmentId)
          : attached.hostId
      })
      if (!workspaceNavigationRequested(outcome)) {
        handleUseGitLabItem(item)
        return
      }
      state.recordFeatureInteraction('gitlab-tasks')
    },
    [handleUseGitLabItem, repos]
  )
  return {
    handleUseWorkItem,
    handleOpenOrUseGitHubWorkItem,
    handleUseGitLabItem,
    handleOpenOrUseGitLabItem
  }
}
