import { isWorktreeRetiredByRemoval } from '#shared/worktree/removal/removal-visibility'
import { appStoreActions } from '@/store/actions'
import { getPaletteWorktreeExecutionHostId } from '@/lib/workspace/search/palette-repo-resolution'
import { getWorkspaceAttachments } from '#shared/workspace-attachments/workspace-attachments'
import {
  getProvenWorkspaceReferenceIdentity,
  parseWorkspaceReferenceUrl
} from '#shared/workspace-attachments/workspace-reference-identity'
import {
  getLinearIssueWorkspaceName,
  getLinkedWorkItemWorkspaceName
} from '#shared/workspace/naming/workspace-name'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'

import { buildLinearWorkspaceSource } from '#shared/new-workspace/workspace-source'
import type { Worktree } from '#shared/worktree/types'
import {
  haveConflictingTaskSourceAccounts,
  type TaskSourceContext
} from '#shared/work-items/task-source-context'
import type { CmdJTaskSearchResult } from './task-search-results'
import { getJiraIssueWorkspaceSeed } from '../task-page/task-page-source-context'
import { useAppStore } from '@/store/index'
import {
  getComposerActionableHostIds,
  resolveGitHubWorkItemComposerStartTarget
} from '@/lib/work-items/github/github-issue-start-target'
import type { WorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'

function sourceMatches(source: TaskSourceContext, target: TaskSourceContext): boolean {
  if (source.provider !== target.provider || source.hostId !== target.hostId) {
    return false
  }
  if (haveConflictingTaskSourceAccounts(source, target)) {
    return false
  }
  const left = source.providerIdentity
  const right = target.providerIdentity
  return !(
    left?.provider === 'linear' &&
    right?.provider === 'linear' &&
    left.workspaceId &&
    right.workspaceId &&
    left.workspaceId !== right.workspaceId
  )
}

export function findCmdJTaskWorkspace(
  result: CmdJTaskSearchResult,
  workspaces: readonly Worktree[]
): Worktree | undefined {
  let identity: string | undefined
  try {
    identity = getProvenWorkspaceReferenceIdentity(
      parseWorkspaceReferenceUrl(result.task.issue.url, result.task.provider)
    )
  } catch {
    return undefined
  }
  if (!identity) {
    return undefined
  }
  return workspaces
    .filter((workspace) => !workspace.isArchived && !isWorktreeRetiredByRemoval(workspace))
    .find((workspace) =>
      getWorkspaceAttachments(workspace).some((item) => {
        if (
          item.provider !== result.task.provider ||
          getProvenWorkspaceReferenceIdentity(item) !== identity
        ) {
          return false
        }
        // Legacy links have no source owner, so only their own execution host is safe.
        return item.taskSourceContext
          ? sourceMatches(item.taskSourceContext, result.sourceContext)
          : (getPaletteWorktreeExecutionHostId(workspace) ?? 'local') ===
              result.sourceContext.hostId
      })
    )
}

export function openCmdJTask(result: CmdJTaskSearchResult, createWorkspace = false): void {
  const task = result.task
  if (createWorkspace) {
    const linkedWorkItem: LinkedWorkItemSummary =
      task.provider === 'linear'
        ? buildLinearWorkspaceSource(task.issue)
        : {
            provider: task.provider,
            type: 'issue',
            number: task.provider === 'jira' ? 0 : task.issue.number,
            title: task.issue.title,
            url: task.issue.url,
            ...(task.provider === 'jira' ? { jiraIdentifier: task.issue.key } : {}),
            ...(task.provider === 'github' && result.initialRepoId
              ? { repoId: result.initialRepoId }
              : {})
          }
    const prefilledName =
      task.provider === 'linear'
        ? getLinearIssueWorkspaceName(task.issue)
        : task.provider === 'jira'
          ? getJiraIssueWorkspaceSeed(task.issue)
          : getLinkedWorkItemWorkspaceName(linkedWorkItem).seedName
    let initialRepoId = result.initialRepoId
    let initialWorkspaceTarget: WorkspaceCreationTargetHint | undefined
    if (task.provider === 'github') {
      const state = useAppStore.getState()
      const startTarget = resolveGitHubWorkItemComposerStartTarget({
        item: {
          type: 'issue',
          number: task.issue.number,
          repoId: result.initialRepoId ?? '',
          repoHostId: result.sourceContext.hostId,
          url: task.issue.url
        },
        repos: state.repos,
        projectHostSetups: state.projectHostSetups,
        settings: state.settings,
        actionableHostIds: getComposerActionableHostIds(state)
      })
      initialRepoId = startTarget.initialRepoId || result.initialRepoId
      initialWorkspaceTarget = startTarget.initialWorkspaceTarget
    }
    queueMicrotask(() =>
      appStoreActions.openModal('new-workspace-composer', {
        linkedWorkItem,
        prefilledName,
        initialRepoId,
        ...(initialWorkspaceTarget ? { initialWorkspaceTarget } : {}),
        taskSourceContext: result.sourceContext,
        telemetrySource: 'command_palette'
      })
    )
    return
  }
  const common = {
    taskSource: task.provider,
    ...(result.initialRepoId ? { preselectedRepoId: result.initialRepoId } : {})
  }
  appStoreActions.openTaskPage(
    task.provider === 'linear'
      ? { ...common, openLinearIssue: task.issue, openLinearSourceContext: result.sourceContext }
      : task.provider === 'jira'
        ? { ...common, openJiraIssue: task.issue, openJiraSourceContext: result.sourceContext }
        : task.provider === 'github'
          ? {
              ...common,
              openGitHubWorkItem: task.issue,
              openGitHubSourceContext: result.sourceContext
            }
          : {
              ...common,
              openGitLabWorkItem: task.issue,
              openGitLabSourceContext: result.sourceContext
            },
    { recordTasksInteraction: false }
  )
}
