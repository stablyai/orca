import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import type { JiraIssue, JiraIssueFilter } from '#shared/jira/jira-types'
import { LINEAR_CLOSED_STATE_TYPES, type LinearIssue } from '#shared/linear/issue-types'
import type { LinearWorkspaceError } from '#shared/linear/workspace-types'
import type { Repo } from '#shared/repository/repo-types'
import {
  normalizeGitHubWorkItemToUnifiedTask,
  normalizeGitLabWorkItemToUnifiedTask,
  normalizeJiraIssueToUnifiedTask,
  normalizeLinearIssueToUnifiedTask,
  type UnifiedTaskItem,
  type UnifiedTaskStateFilter
} from '#shared/work-items/unified-task-item'
import type { PluginTaskQueryFn, SingleSourceQueryResult } from './task-source-plugin-query'
import {
  buildGitHubSearchQueries,
  buildUnifiedJiraJql,
  builtinReport,
  errorMessage,
  matchesOpenClosedState,
  matchesQuery,
  providerErrorText,
  type ProviderErrorLike
} from './task-source-query-filters'

export type {
  PluginTaskQueryFn,
  PluginTaskQueryOutcome,
  PluginTaskSourceEntry,
  SingleSourceQueryResult
} from './task-source-plugin-query'
export { queryPluginSource } from './task-source-plugin-query'
export { buildUnifiedJiraJql } from './task-source-query-filters'

type GitHubWorkItemLike = Omit<GitHubWorkItem, 'repoId'> & { repoId?: string }
type GitLabWorkItemLike = Omit<GitLabWorkItem, 'repoId'> & { repoId?: string }

export type UnifiedLinearListFilter = 'open' | 'closed' | 'all'
export type LinearIssuesListResponse =
  | LinearIssue[]
  | { items: LinearIssue[]; errors?: (LinearWorkspaceError | ProviderErrorLike)[] }

export type TaskSourceQueryDeps = {
  listGitHubRepoWorkItems: (
    repoId: string,
    limit: number,
    query?: string
  ) => Promise<{
    items: GitHubWorkItemLike[]
    errors?: { issues?: ProviderErrorLike; prs?: ProviderErrorLike }
  }>
  listGitLabRepoWorkItems: (
    repoId: string,
    state: 'opened' | 'closed' | 'merged' | 'all',
    perPage: number,
    query?: string
  ) => Promise<{ items: GitLabWorkItemLike[]; error?: ProviderErrorLike }>
  isLinearConnected: () => Promise<boolean>
  listLinearIssues: (
    filter: UnifiedLinearListFilter,
    limit: number
  ) => Promise<LinearIssuesListResponse>
  searchLinearIssues?: (query: string, limit: number) => Promise<LinearIssue[]>
  isJiraConnected: () => Promise<boolean>
  listJiraIssues: (filter: JiraIssueFilter, limit: number) => Promise<JiraIssue[]>
  searchJiraIssues?: (jql: string, limit: number) => Promise<JiraIssue[]>
  queryPluginTaskSource: PluginTaskQueryFn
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
  const githubQueries = buildGitHubSearchQueries(options.state, options.query)
  const settled = await Promise.allSettled(
    gitRepos.map(async (repo) => {
      const responses = await Promise.allSettled(
        githubQueries.map((githubQuery) =>
          deps.listGitHubRepoWorkItems(repo.id, perRepoLimit, githubQuery)
        )
      )
      const partialErrors: string[] = []
      const seenIds = new Set<string>()
      const mergedItems: UnifiedTaskItem[] = []
      let fulfilledCount = 0
      for (const result of responses) {
        if (result.status === 'rejected') {
          partialErrors.push(errorMessage(result.reason))
          continue
        }
        fulfilledCount += 1
        const response = result.value
        for (const err of [response.errors?.issues, response.errors?.prs]) {
          const text = providerErrorText(err)
          if (text) {
            partialErrors.push(text)
          }
        }
        for (const item of response.items) {
          const normalized = normalizeGitHubWorkItemToUnifiedTask(item, {
            id: repo.id,
            displayName: repo.displayName
          })
          if (!seenIds.has(normalized.id)) {
            seenIds.add(normalized.id)
            mergedItems.push(normalized)
          }
        }
      }
      if (fulfilledCount === 0 && partialErrors.length > 0) {
        throw new Error(partialErrors.join('; '))
      }
      return { items: mergedItems, partialErrors }
    })
  )
  const items: UnifiedTaskItem[] = []
  const errors: string[] = []
  let failedRepos = 0
  for (let i = 0; i < settled.length; i++) {
    const outcome = settled[i]
    if (outcome.status === 'fulfilled') {
      const filtered = outcome.value.items.filter((item) =>
        matchesOpenClosedState(item.state, options.state)
      )
      items.push(...filtered)
      if (outcome.value.partialErrors.length > 0) {
        errors.push(`${gitRepos[i].displayName}: ${outcome.value.partialErrors.join('; ')}`)
        if (filtered.length === 0 && outcome.value.items.length === 0) {
          failedRepos += 1
        }
      }
    } else {
      failedRepos += 1
      errors.push(`${gitRepos[i].displayName}: ${errorMessage(outcome.reason)}`)
    }
  }
  return {
    items,
    report: builtinReport(
      'github',
      failedRepos === gitRepos.length && items.length === 0 ? 'error' : 'ok',
      items.length,
      gitRepos.map((repo) => repo.id),
      errors.length > 0 ? errors.join('; ') : undefined
    )
  }
}

async function querySingleGitLabRepo(
  deps: TaskSourceQueryDeps,
  repo: Repo,
  gitlabStates: readonly ('opened' | 'closed' | 'merged' | 'all')[],
  perRepoLimit: number,
  query?: string
): Promise<{ items: UnifiedTaskItem[]; partialErrors: string[] }> {
  const responses = await Promise.allSettled(
    gitlabStates.map((gitlabState) =>
      deps.listGitLabRepoWorkItems(repo.id, gitlabState, perRepoLimit, query)
    )
  )
  const partialErrors: string[] = []
  const seenIds = new Set<string>()
  const mergedItems: UnifiedTaskItem[] = []
  let fulfilledCount = 0
  for (const result of responses) {
    if (result.status === 'rejected') {
      partialErrors.push(errorMessage(result.reason))
      continue
    }
    fulfilledCount += 1
    const errText = providerErrorText(result.value.error)
    if (errText) {
      partialErrors.push(errText)
    }
    for (const item of result.value.items) {
      const normalized = normalizeGitLabWorkItemToUnifiedTask(item, {
        id: repo.id,
        displayName: repo.displayName
      })
      if (!seenIds.has(normalized.id)) {
        seenIds.add(normalized.id)
        mergedItems.push(normalized)
      }
    }
  }
  if (fulfilledCount === 0 && partialErrors.length > 0) {
    throw new Error(partialErrors.join('; '))
  }
  return { items: mergedItems, partialErrors }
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
  // GitLab separates merged MRs from closed MRs, so --state closed queries both and deduplicates.
  const gitlabStates: readonly ('opened' | 'closed' | 'merged' | 'all')[] =
    options.state === 'open'
      ? ['opened']
      : options.state === 'closed'
        ? ['closed', 'merged']
        : ['all']
  const perRepoLimit = Math.max(10, Math.min(options.limit, 50))
  const settled = await Promise.allSettled(
    gitRepos.map((repo) =>
      querySingleGitLabRepo(deps, repo, gitlabStates, perRepoLimit, options.query)
    )
  )
  const items: UnifiedTaskItem[] = []
  const errors: string[] = []
  let failedRepos = 0
  for (let i = 0; i < settled.length; i++) {
    const outcome = settled[i]
    if (outcome.status === 'fulfilled') {
      items.push(...outcome.value.items)
      if (outcome.value.partialErrors.length > 0) {
        errors.push(`${gitRepos[i].displayName}: ${outcome.value.partialErrors.join('; ')}`)
        if (outcome.value.items.length === 0) {
          failedRepos += 1
        }
      }
    } else {
      failedRepos += 1
      errors.push(`${gitRepos[i].displayName}: ${errorMessage(outcome.reason)}`)
    }
  }
  return {
    items,
    report: builtinReport(
      'gitlab',
      failedRepos === gitRepos.length && items.length === 0 ? 'error' : 'ok',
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
    const trimmedQuery = options.query?.trim()
    const linearFilter: UnifiedLinearListFilter = options.state
    const fetchLimit = Math.min(Math.max(options.limit, 20), 100)
    const rawResponse =
      trimmedQuery && deps.searchLinearIssues
        ? await deps.searchLinearIssues(
            trimmedQuery,
            Math.min(Math.max(options.limit * 2, 40), 100)
          )
        : await deps.listLinearIssues(linearFilter, fetchLimit)
    const rawIssues = Array.isArray(rawResponse) ? rawResponse : rawResponse.items
    const rawErrors = Array.isArray(rawResponse) ? [] : (rawResponse.errors ?? [])
    const errorMessages = rawErrors
      .map((err) => {
        if (err && typeof err === 'object' && 'workspaceId' in err) {
          const label = err.workspaceName?.trim() || err.workspaceId
          const text = err.message?.trim()
          return text ? `${label}: ${text}` : null
        }
        return providerErrorText(err)
      })
      .filter((text): text is string => Boolean(text))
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
      .slice(0, options.limit)
    return {
      items,
      report: builtinReport(
        'linear',
        errorMessages.length > 0 && rawIssues.length === 0 ? 'error' : 'ok',
        items.length,
        [],
        errorMessages.length > 0 ? errorMessages.join('; ') : undefined
      )
    }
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
    const fetchLimit = Math.min(Math.max(options.limit, 30), 100)
    const rawIssues = deps.searchJiraIssues
      ? await deps.searchJiraIssues(buildUnifiedJiraJql(options.state, options.query), fetchLimit)
      : await deps.listJiraIssues(options.state === 'closed' ? 'done' : 'all', fetchLimit)
    const items = rawIssues
      .filter((issue) => {
        if (options.state === 'all') {
          return true
        }
        const isDone = issue.status.categoryKey.toLowerCase() === 'done'
        return options.state === 'closed' ? isDone : !isDone
      })
      .map((issue) => normalizeJiraIssueToUnifiedTask(issue))
      .filter((item) => (deps.searchJiraIssues ? true : matchesQuery(item, options.query)))
      .slice(0, options.limit)
    return { items, report: builtinReport('jira', 'ok', items.length, []) }
  } catch (error) {
    return { items: [], report: builtinReport('jira', 'error', 0, [], errorMessage(error)) }
  }
}
