import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import type { JiraIssue, JiraIssueFilter } from '../../../../../shared/jira/jira-types'
import {
  LINEAR_CLOSED_STATE_TYPES,
  type LinearIssue
} from '../../../../../shared/linear/issue-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { TaskProvider } from '../../../../../shared/work-items/task-providers'
import {
  normalizeGitHubWorkItemToUnifiedTask,
  normalizeGitLabWorkItemToUnifiedTask,
  normalizeJiraIssueToUnifiedTask,
  normalizeLinearIssueToUnifiedTask,
  type UnifiedTaskItem,
  type UnifiedTaskSourceReport,
  type UnifiedTaskSourceStatus,
  type UnifiedTaskStateFilter
} from '../../../../../shared/work-items/unified-task-item'
import type { PluginTaskQueryFn, SingleSourceQueryResult } from './task-source-plugin-query'

export type {
  PluginTaskQueryFn,
  PluginTaskQueryOutcome,
  PluginTaskSourceEntry,
  SingleSourceQueryResult
} from './task-source-plugin-query'
export { queryPluginSource } from './task-source-plugin-query'

type GitHubWorkItemLike = Omit<GitHubWorkItem, 'repoId'> & { repoId?: string }
type GitLabWorkItemLike = Omit<GitLabWorkItem, 'repoId'> & { repoId?: string }

export type TaskSourceQueryDeps = {
  listGitHubRepoWorkItems: (
    repoId: string,
    limit: number,
    query?: string
  ) => Promise<{ items: GitHubWorkItemLike[] }>
  listGitLabRepoWorkItems: (
    repoId: string,
    state: 'opened' | 'closed' | 'all',
    perPage: number,
    query?: string
  ) => Promise<{ items: GitLabWorkItemLike[] }>
  isLinearConnected: () => Promise<boolean>
  listLinearIssues: (limit: number) => Promise<LinearIssue[]>
  isJiraConnected: () => Promise<boolean>
  listJiraIssues: (filter: JiraIssueFilter, limit: number) => Promise<JiraIssue[]>
  queryPluginTaskSource: PluginTaskQueryFn
}

const BUILTIN_META: Record<TaskProvider, { label: string; scope: 'repo' | 'account' }> = {
  github: { label: 'GitHub', scope: 'repo' },
  gitlab: { label: 'GitLab', scope: 'repo' },
  linear: { label: 'Linear', scope: 'account' },
  jira: { label: 'Jira', scope: 'account' }
}

function builtinReport(
  sourceId: TaskProvider,
  status: UnifiedTaskSourceStatus,
  itemCount: number,
  repoIds: string[],
  message?: string
): UnifiedTaskSourceReport {
  return {
    sourceId,
    label: BUILTIN_META[sourceId].label,
    kind: 'builtin',
    scope: BUILTIN_META[sourceId].scope,
    status,
    itemCount,
    repoIds,
    ...(message ? { message } : {})
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function matchesQuery(item: UnifiedTaskItem, query?: string): boolean {
  const needle = query?.trim().toLowerCase()
  if (!needle) {
    return true
  }
  return [
    item.key,
    item.title,
    item.state,
    item.author ?? '',
    item.repoName ?? '',
    ...(item.labels ?? []),
    ...(item.assignees ?? [])
  ]
    .join(' ')
    .toLowerCase()
    .includes(needle)
}

function matchesOpenClosedState(state: string, filter: UnifiedTaskStateFilter): boolean {
  if (filter === 'all') {
    return true
  }
  const lowered = state.trim().toLowerCase()
  const isClosed =
    lowered === 'closed' ||
    lowered === 'merged' ||
    lowered === 'done' ||
    lowered === 'completed' ||
    lowered === 'canceled' ||
    lowered === 'cancelled' ||
    lowered === 'duplicate'
  return filter === 'closed' ? isClosed : !isClosed
}

export async function queryGitHubSource(
  deps: TaskSourceQueryDeps,
  repos: readonly Repo[],
  options: { query?: string; state: UnifiedTaskStateFilter; limit: number }
): Promise<SingleSourceQueryResult> {
  const gitRepos = repos.filter((repo) => repo.kind !== 'folder')
  if (gitRepos.length === 0) {
    return {
      items: [],
      report: builtinReport('github', 'skipped', 0, [], 'No GitHub-backed repositories matched.')
    }
  }
  const perRepoLimit = Math.max(10, Math.min(options.limit, 50))
  const settled = await Promise.allSettled(
    gitRepos.map(async (repo) => {
      const response = await deps.listGitHubRepoWorkItems(repo.id, perRepoLimit, options.query)
      return response.items.map((item) =>
        normalizeGitHubWorkItemToUnifiedTask(item, { id: repo.id, displayName: repo.displayName })
      )
    })
  )
  const items: UnifiedTaskItem[] = []
  const errors: string[] = []
  for (let i = 0; i < settled.length; i++) {
    const outcome = settled[i]
    if (outcome.status === 'fulfilled') {
      items.push(
        ...outcome.value.filter((item) => matchesOpenClosedState(item.state, options.state))
      )
    } else {
      errors.push(`${gitRepos[i].displayName}: ${errorMessage(outcome.reason)}`)
    }
  }
  return {
    items,
    report: builtinReport(
      'github',
      errors.length === gitRepos.length ? 'error' : 'ok',
      items.length,
      gitRepos.map((repo) => repo.id),
      errors.length > 0 ? errors.join('; ') : undefined
    )
  }
}

export async function queryGitLabSource(
  deps: TaskSourceQueryDeps,
  repos: readonly Repo[],
  options: { query?: string; state: UnifiedTaskStateFilter; limit: number }
): Promise<SingleSourceQueryResult> {
  const gitRepos = repos.filter((repo) => repo.kind !== 'folder')
  if (gitRepos.length === 0) {
    return {
      items: [],
      report: builtinReport('gitlab', 'skipped', 0, [], 'No GitLab-backed repositories matched.')
    }
  }
  const gitlabState = options.state === 'open' ? 'opened' : options.state
  const perRepoLimit = Math.max(10, Math.min(options.limit, 50))
  const settled = await Promise.allSettled(
    gitRepos.map(async (repo) => {
      const response = await deps.listGitLabRepoWorkItems(
        repo.id,
        gitlabState,
        perRepoLimit,
        options.query
      )
      return response.items.map((item) =>
        normalizeGitLabWorkItemToUnifiedTask(item, { id: repo.id, displayName: repo.displayName })
      )
    })
  )
  const items: UnifiedTaskItem[] = []
  const errors: string[] = []
  for (let i = 0; i < settled.length; i++) {
    const outcome = settled[i]
    if (outcome.status === 'fulfilled') {
      items.push(...outcome.value)
    } else {
      errors.push(`${gitRepos[i].displayName}: ${errorMessage(outcome.reason)}`)
    }
  }
  return {
    items,
    report: builtinReport(
      'gitlab',
      errors.length === gitRepos.length ? 'error' : 'ok',
      items.length,
      gitRepos.map((repo) => repo.id),
      errors.length > 0 ? errors.join('; ') : undefined
    )
  }
}

export async function queryLinearSource(
  deps: TaskSourceQueryDeps,
  options: { query?: string; state: UnifiedTaskStateFilter; limit: number }
): Promise<SingleSourceQueryResult> {
  try {
    if (!(await deps.isLinearConnected())) {
      return {
        items: [],
        report: builtinReport('linear', 'skipped', 0, [], 'Linear is not connected.')
      }
    }
    const rawIssues = await deps.listLinearIssues(Math.min(Math.max(options.limit, 20), 100))
    const items = rawIssues
      .filter((issue) => {
        if (options.state === 'all') {
          return true
        }
        const isClosed = LINEAR_CLOSED_STATE_TYPES.includes(issue.state.type.toLowerCase())
        return options.state === 'closed' ? isClosed : !isClosed
      })
      .map((issue) => normalizeLinearIssueToUnifiedTask(issue))
      .filter((item) => matchesQuery(item, options.query))
    return { items, report: builtinReport('linear', 'ok', items.length, []) }
  } catch (error) {
    return { items: [], report: builtinReport('linear', 'error', 0, [], errorMessage(error)) }
  }
}

export async function queryJiraSource(
  deps: TaskSourceQueryDeps,
  options: { query?: string; state: UnifiedTaskStateFilter; limit: number }
): Promise<SingleSourceQueryResult> {
  try {
    if (!(await deps.isJiraConnected())) {
      return {
        items: [],
        report: builtinReport('jira', 'skipped', 0, [], 'Jira is not connected.')
      }
    }
    const filter: JiraIssueFilter = options.state === 'closed' ? 'done' : 'all'
    const rawIssues = await deps.listJiraIssues(filter, Math.min(Math.max(options.limit, 30), 100))
    const items = rawIssues
      .filter((issue) => {
        if (options.state === 'all') {
          return true
        }
        const isDone = issue.status.categoryKey.toLowerCase() === 'done'
        return options.state === 'closed' ? isDone : !isDone
      })
      .map((issue) => normalizeJiraIssueToUnifiedTask(issue))
      .filter((item) => matchesQuery(item, options.query))
    return { items, report: builtinReport('jira', 'ok', items.length, []) }
  } catch (error) {
    return { items: [], report: builtinReport('jira', 'error', 0, [], errorMessage(error)) }
  }
}
