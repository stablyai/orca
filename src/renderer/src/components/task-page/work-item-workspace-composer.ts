import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import type { JiraIssue } from '../../../../shared/jira/jira-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import { getWorkItemRepo } from '@/lib/work-items/work-item-repo-row'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import type { AppState } from '@/store/types'
import {
  getGitHubWorkItemWorkspaceSeed,
  getGitLabWorkItemWorkspaceSeed,
  getJiraIssueWorkspaceSeed
} from './task-page-source-context'

type OpenModal = AppState['openModal']

export function openComposerForGitHubWorkItem(
  repos: readonly Repo[],
  openModal: OpenModal,
  item: GitHubWorkItem
): void {
  const linkedWorkItem: LinkedWorkItemSummary = {
    provider: 'github',
    type: item.type,
    number: item.number,
    title: item.title,
    url: item.url,
    ...(item.repoId ? { repoId: item.repoId } : {})
  }
  openModal('new-workspace-composer', {
    linkedWorkItem,
    initialGitHubWorkItem: item,
    taskSourceContext: getTaskPageRepoSourceContext(getWorkItemRepo(repos, item), 'github'),
    prefilledName: getGitHubWorkItemWorkspaceSeed(item),
    initialRepoId: item.repoId,
    enableIssueAutomation: item.type === 'issue',
    telemetrySource: 'sidebar'
  })
}

export function openComposerForGitLabWorkItem(
  repos: readonly Repo[],
  openModal: OpenModal,
  item: GitLabWorkItem
): void {
  const linkedWorkItem: LinkedWorkItemSummary = {
    provider: 'gitlab',
    type: item.type,
    number: item.number,
    title: item.title,
    url: item.url,
    ...(item.repoId ? { repoId: item.repoId } : {})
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
}

export function openComposerForJiraIssue(
  openModal: OpenModal,
  issue: JiraIssue,
  initialRepoId: string | undefined
): void {
  const linkedWorkItem: LinkedWorkItemSummary = {
    provider: 'jira',
    type: 'issue',
    number: 0,
    title: issue.title,
    url: issue.url,
    jiraIdentifier: issue.key
  }
  openModal('new-workspace-composer', {
    linkedWorkItem,
    prefilledName: getJiraIssueWorkspaceSeed(issue),
    initialRepoId,
    telemetrySource: 'sidebar'
  })
}
