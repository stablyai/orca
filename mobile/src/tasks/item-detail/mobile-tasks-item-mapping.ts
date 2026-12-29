import { translate, type Translate } from '../../i18n/mobile-i18n'

import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../src/shared/github/repositories/repository-identity'
import type { GitHubProjectRow, LinearFilter } from '../mobile-tasks-view-state-types'
import type { ActionableTaskItem, TaskItem } from '../mobile-tasks-project-workspace-types'
import type { MobilePalette } from '../../theme/mobile-theme'
import type { JiraIssue } from '../../../../src/shared/jira/jira-types'
import type {
  GitHubWorkItem,
  GitLabTodo,
  GitLabWorkItem,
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

export function canCreateWorkspaceFromProjectRow(row: GitHubProjectRow): boolean {
  // Match desktop: Project Start work requires a backed issue/PR with enough identity to link the work item.
  return projectRowType(row) !== null && row.content.number != null && Boolean(row.content.url)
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

const GITHUB_PROJECT_OPTION_COLORS: Record<string, string> = {
  GRAY: '#8b949e',
  RED: '#f85149',
  ORANGE: '#db6d28',
  YELLOW: '#d29922',
  GREEN: '#3fb950',
  BLUE: '#58a6ff',
  PURPLE: '#bc8cff',
  PINK: '#db61a2'
}

export function githubProjectOptionColor(
  color: string | null | undefined,
  colors: MobilePalette
): string {
  if (!color) {
    return colors.textMuted
  }
  const upper = color.toUpperCase()
  const mapped = GITHUB_PROJECT_OPTION_COLORS[upper]
  if (mapped) {
    return mapped
  }
  const hex = color.startsWith('#') ? color : `#${color}`
  return /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : colors.textMuted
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
  repo: RepoSummary,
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
  repo: RepoSummary,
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
  return item
}

/** How people name the item: #12, !12, ABC-12. */
export function taskItemReference(item: ActionableTaskItem): string {
  switch (item.provider) {
    case 'github':
      return `#${item.source.number}`
    case 'gitlab':
      return `${item.source.type === 'mr' ? '!' : '#'}${item.source.number}`
    case 'linear':
      return item.source.identifier
    case 'jira':
      return item.source.key
  }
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
        : item.status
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

export function createLinearTask(issue: LinearIssue): TaskItem {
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
