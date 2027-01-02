import { translate, type Translate } from '../../i18n/mobile-i18n'

import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '#shared/github/repositories/repository-identity'
import type { GitHubProjectRow, LinearFilter } from '../mobile-tasks-view-state-types'
import type {
  ActionableTaskItem,
  HostedTaskItem,
  TaskItem
} from '../mobile-tasks-project-workspace-types'
import {
  giteaOrStoredStatusLabel,
  giteaStatusLabel
} from '../providers/gitea/mobile-gitea-status-label'
import type { JiraIssue } from '#shared/jira/jira-types'
import type {
  DetailPayload,
  GitHubWorkItem,
  GitLabTodo,
  GitLabWorkItem,
  LinearIssueChild,
  RepoSummary
} from '../mobile-tasks-provider-detail-types'
import type { LinearMobileIssue as LinearIssue } from '../providers/linear/linear-mobile-issue-read'

export function taskTime(value: string): number {
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : 0
}

export function formatUpdatedAt(value: string, t: Translate = translate, now = Date.now()): string {
  const time = taskTime(value)
  if (!time) {
    return ''
  }
  const minutes = Math.max(0, Math.floor((now - time) / 60_000))
  if (minutes < 60) {
    return t('worktree.agentRowDisplay.minutes', '{{count}}m', {
      count: minutes,
      defaultValue_one: '{{count}}m'
    })
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return t('worktree.agentRowDisplay.hours', '{{count}}h', {
      count: hours,
      defaultValue_one: '{{count}}h'
    })
  }
  return t('worktree.agentRowDisplay.days', '{{count}}d', {
    count: Math.floor(hours / 24),
    defaultValue_one: '{{count}}d'
  })
}

export function normalizeLinearFilter(value: unknown): LinearFilter {
  return value === 'assigned' || value === 'created' || value === 'completed' || value === 'all'
    ? value
    : 'all'
}

export function projectRowType(row: GitHubProjectRow): 'issue' | 'pr' | null {
  if (row.itemType === 'ISSUE') {
    return 'issue'
  }
  if (row.itemType === 'PULL_REQUEST') {
    return 'pr'
  }
  return null
}

export function splitRepositorySlug(slug: string | null): { owner: string; repo: string } | null {
  const [owner, repo] = slug?.split('/') ?? []
  return owner && repo ? { owner, repo } : null
}

export function projectRowGitHubRepository(
  row: GitHubProjectRow,
  host: string
): GitHubOwnerRepo | null {
  const slug = splitRepositorySlug(row.content.repository)
  return slug ? { ...slug, host } : null
}

export const englishStatusFallback: Translate = (_key, fallback) => fallback

export function projectRowStatusLabel(row: GitHubProjectRow, t: Translate = translate): string {
  if (row.itemType === 'REDACTED') {
    return t('tasks.itemMapping.status.restricted', 'Restricted')
  }
  if (row.itemType === 'DRAFT_ISSUE' || row.content.isDraft) {
    return t('tasks.row.draft', 'Draft')
  }
  if (row.content.state === 'MERGED') {
    return t('tasks.options.mergedState', 'Merged')
  }
  return row.content.state === 'CLOSED'
    ? t('tasks.options.closedState', 'Closed')
    : t('tasks.options.openState', 'Open')
}

export function gitHubStatusLabel(item: GitHubWorkItem, t: Translate = translate): string {
  return item.state === 'merged'
    ? t('tasks.options.mergedState', 'Merged')
    : item.state === 'draft'
      ? t('tasks.row.draft', 'Draft')
      : item.state === 'closed'
        ? t('tasks.options.closedState', 'Closed')
        : t('tasks.options.openState', 'Open')
}

export function gitHubTaskSubtitle(item: GitHubWorkItem): string {
  return `${item.repoName} ${item.type === 'pr' ? '#' : '#'}${item.number}`
}

export function createGitHubTask(
  repo: Pick<RepoSummary, 'id' | 'displayName'>,
  item: Omit<GitHubWorkItem, 'repoId' | 'repoName'>
) {
  const source: GitHubWorkItem = { ...item, repoId: repo.id, repoName: repo.displayName }
  return {
    key: `github:${repo.id}:${item.type}:${item.number}`,
    provider: 'github' as const,
    title: item.title,
    subtitle: gitHubTaskSubtitle(source),
    status: gitHubStatusLabel(source, englishStatusFallback),
    updatedAt: item.updatedAt,
    source
  }
}

function gitLabStatusLabel(item: GitLabWorkItem, t: Translate = translate): string {
  if (item.state === 'opened') {
    return t('tasks.options.openState', 'Open')
  }
  if (item.state === 'merged') {
    return t('tasks.options.mergedState', 'Merged')
  }
  if (item.state === 'draft') {
    return t('tasks.row.draft', 'Draft')
  }
  return item.state === 'closed'
    ? t('tasks.options.closedState', 'Closed')
    : t('tasks.itemMapping.status.locked', 'Locked')
}

export function createGitLabTask(
  repo: Pick<RepoSummary, 'id' | 'displayName'>,
  item: Omit<GitLabWorkItem, 'repoId' | 'repoName'>
) {
  const source: GitLabWorkItem = { ...item, repoId: repo.id, repoName: repo.displayName }
  return {
    key: `gitlab:${repo.id}:${item.type}:${item.number}`,
    provider: 'gitlab' as const,
    title: item.title,
    subtitle: `${repo.displayName} ${item.type === 'mr' ? '!' : '#'}${item.number}`,
    status: gitLabStatusLabel(source, englishStatusFallback),
    updatedAt: item.updatedAt,
    source
  }
}

export type HostedItemState = 'open' | 'closed' | 'merged'

/** The open item as a change just left it, before any list has read it again. */
export function withHostedItemState(item: HostedTaskItem, state: HostedItemState): HostedTaskItem
export function withHostedItemState(
  item: ActionableTaskItem,
  state: HostedItemState
): ActionableTaskItem
export function withHostedItemState(
  item: ActionableTaskItem,
  state: HostedItemState
): ActionableTaskItem {
  if (item.provider === 'github') {
    const source = { ...item.source, state }
    return { ...item, source, status: gitHubStatusLabel(source, englishStatusFallback) }
  }
  if (item.provider === 'gitlab') {
    const source = { ...item.source, state: state === 'open' ? ('opened' as const) : state }
    return { ...item, source, status: gitLabStatusLabel(source, englishStatusFallback) }
  }
  if (item.provider === 'gitea') {
    const source = { ...item.source, state }
    return { ...item, source, status: giteaStatusLabel(source, englishStatusFallback) }
  }
  return item
}

export function gitLabTodoTargetLabel(
  todo: Pick<GitLabTodo, 'targetType'>,
  t: Translate = translate
): string {
  return todo.targetType === 'MergeRequest'
    ? t('sourceControl.hubTab.mergeRequest', 'Merge request')
    : todo.targetType === 'Issue'
      ? t('tasks.projectDetailDrawer.issue', 'Issue')
      : t('tasks.itemMapping.target.gitlabTodo', 'GitLab todo')
}

const GITLAB_TODO_ACTION_LABELS: Record<string, (t: Translate) => string> = {
  assigned: (t) => t('tasks.itemMapping.gitlabTodoAction.assigned', 'assigned'),
  mentioned: (t) => t('tasks.itemMapping.gitlabTodoAction.mentioned', 'mentioned'),
  build_failed: (t) => t('tasks.itemMapping.gitlabTodoAction.buildFailed', 'build failed'),
  marked: (t) => t('tasks.itemMapping.gitlabTodoAction.marked', 'marked'),
  approval_required: (t) =>
    t('tasks.itemMapping.gitlabTodoAction.approvalRequired', 'approval required'),
  unmergeable: (t) => t('tasks.itemMapping.gitlabTodoAction.unmergeable', 'unmergeable'),
  directly_addressed: (t) =>
    t('tasks.itemMapping.gitlabTodoAction.directlyAddressed', 'directly addressed'),
  merge_train_removed: (t) =>
    t('tasks.itemMapping.gitlabTodoAction.mergeTrainRemoved', 'merge train removed'),
  review_requested: (t) =>
    t('tasks.itemMapping.gitlabTodoAction.reviewRequested', 'review requested'),
  review_submitted: (t) =>
    t('tasks.itemMapping.gitlabTodoAction.reviewSubmitted', 'review submitted'),
  ok_to_merge: (t) => t('tasks.itemMapping.gitlabTodoAction.okToMerge', 'ok to merge'),
  member_access_requested: (t) =>
    t('tasks.itemMapping.gitlabTodoAction.memberAccessRequested', 'member access requested')
}

function gitLabTodoActionLabel(actionName: string, t: Translate = translate): string {
  const known = Object.hasOwn(GITLAB_TODO_ACTION_LABELS, actionName)
    ? GITLAB_TODO_ACTION_LABELS[actionName]
    : undefined
  return known
    ? known(t)
    : actionName.replace(/_/g, ' ') || t('worktree.workspaceStatus.todo', 'Todo')
}

export function taskStatusLabel(item: TaskItem, t: Translate = translate): string {
  return item.provider === 'github'
    ? gitHubStatusLabel(item.source, t)
    : item.provider === 'gitlab'
      ? gitLabStatusLabel(item.source, t)
      : item.provider === 'gitlabTodo'
        ? gitLabTodoActionLabel(item.source.actionName, t)
        : giteaOrStoredStatusLabel(item, t)
}

function gitLabTodoTargetRef(todo: Pick<GitLabTodo, 'targetType' | 'targetIid'>): string {
  if (!todo.targetIid) {
    return ''
  }
  if (todo.targetType === 'MergeRequest') {
    return `!${todo.targetIid}`
  }
  if (todo.targetType === 'Issue') {
    return `#${todo.targetIid}`
  }
  return String(todo.targetIid)
}

export function createGitLabTodoTask(todo: GitLabTodo): TaskItem {
  const targetRef = gitLabTodoTargetRef(todo)
  return {
    key: `gitlab-todo:${todo.id}`,
    provider: 'gitlabTodo',
    title: todo.targetTitle || todo.targetUrl,
    subtitle: `${todo.projectPath}${targetRef ? ` ${targetRef}` : ''}`,
    status: todo.actionName.replace(/_/g, ' ') || 'Todo',
    updatedAt: todo.updatedAt,
    source: todo
  }
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = []
  let nextIndex = 0
  async function run(): Promise<void> {
    while (nextIndex < items.length) {
      const index = nextIndex
      nextIndex += 1
      results[index] = await worker(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()))
  return results
}

export function createJiraTask(issue: JiraIssue): Extract<TaskItem, { provider: 'jira' }> {
  const project = issue.project.name.trim() || issue.project.key
  return {
    // Site-qualify keys because all-sites queries can return colliding issue ids.
    key: `jira:${issue.siteId ?? 'site'}:${issue.id}`,
    provider: 'jira',
    title: issue.title,
    subtitle: `${issue.key} · ${project}`,
    status: issue.status.name,
    updatedAt: issue.updatedAt,
    source: issue
  }
}

export function createLinearTask(issue: LinearIssue): Extract<TaskItem, { provider: 'linear' }> {
  return {
    key: `linear:${issue.workspaceId ?? 'workspace'}:${issue.id}`,
    provider: 'linear',
    title: issue.title,
    subtitle: `${issue.identifier} · ${issue.team.name}`,
    status: issue.state.name,
    updatedAt: issue.updatedAt,
    source: issue
  }
}

/** A sub-issue as its parent lists it: no state, labels or owner until it is read. */
export function createLinearSubIssueTask(
  child: LinearIssueChild,
  parent: Extract<TaskItem, { provider: 'linear' }>
): Extract<TaskItem, { provider: 'linear' }> {
  return createLinearTask({
    ...child,
    workspaceId: parent.source.workspaceId,
    team: parent.source.team,
    state: { name: '', type: '', color: '' },
    labels: [],
    priority: 0,
    updatedAt: ''
  })
}

export function linearDetail(issue: LinearIssue): Extract<DetailPayload, { provider: 'linear' }> {
  return {
    provider: 'linear',
    description: issue.description ?? '',
    comments: [],
    labels: issue.labels,
    assignee: issue.assignee?.displayName,
    project: issue.project,
    children: issue.subIssues ?? []
  }
}

export function jiraDetail(issue: JiraIssue): Extract<DetailPayload, { provider: 'jira' }> {
  return {
    provider: 'jira',
    description: issue.description ?? '',
    comments: [],
    labels: issue.labels ?? [],
    assignee: issue.assignee?.displayName,
    projectName: issue.project.name || issue.project.key,
    issueTypeName: issue.issueType.name,
    priorityName: issue.priority?.name
  }
}

export function isReviewItem(item: ActionableTaskItem): boolean {
  return (
    (item.provider === 'github' && item.source.type === 'pr') ||
    (item.provider === 'gitlab' && item.source.type === 'mr') ||
    (item.provider === 'gitea' && item.source.type === 'pr')
  )
}

/** What an item's own row already says of its details, for its page before they are read. */
export function rowDetail(item: ActionableTaskItem): DetailPayload {
  switch (item.provider) {
    case 'github':
      return {
        provider: 'github',
        body: '',
        comments: [],
        labels: item.source.labels,
        assignees: [],
        checks: []
      }
    case 'gitlab':
      return {
        provider: 'gitlab',
        body: '',
        comments: [],
        labels: item.source.labels,
        assignees: [],
        pipelineJobs: []
      }
    case 'gitea':
      return {
        provider: 'gitea',
        targetKey: item.key,
        body: '',
        comments: [],
        labels: [],
        assignees: [],
        checks: []
      }
    case 'linear':
      return linearDetail(item.source)
    case 'jira':
      return jiraDetail(item.source)
  }
}
