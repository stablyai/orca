import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { fetchJiraTaskIssues } from '../providers/jira/mobile-jira-task-source'
import { joinSentences } from '../../../../src/shared/text/sentence-joining'
import { translate } from '../../i18n/mobile-i18n'
import { gitlabTodoListRead } from './mobile-task-list-operations'
import {
  gitlabWorkItemSearchRead,
  linearAssignedIssueListRead,
  linearIssueSearchRead
} from '../providers/mobile-task-source-search-operations'
import { GITHUB_REPO_CONCURRENCY, GITLAB_PER_PAGE, LINEAR_LIMIT } from './mobile-tasks-options'
import type { GitLabWorkItem, RepoSummary } from '../mobile-tasks-provider-detail-types'
import { LINEAR_ISSUE_LIST_MAX_TEAM_IDS } from '../../../../src/shared/linear/issue-attribute-filter'
import type { JiraIssueFilter } from '../../../../src/shared/jira/jira-types'
import type { GitLabFilter, GitLabView, LinearFilter } from '../mobile-tasks-view-state-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { buildPartialRepositoryNotice } from '../repositories/mobile-tasks-repository-presentation'
import {
  createGitLabTask,
  createGitLabTodoTask,
  createJiraTask,
  createLinearTask,
  mapWithConcurrency,
  taskTime
} from '../item-detail/mobile-tasks-item-mapping'
import { sortLinearIssues } from '../item-detail/mobile-tasks-reviewer-linear'
import { linearIssueListFailure } from '../providers/task-source-search-reply-schema'
import type { TaskListSnapshot } from '../screen-state/task-queries'
import type { GitHubItemsPageResult } from './github-work-item-list-fetch'
import { initialGitHubStreamPagination } from './task-stream-pagination'
import {
  shouldWakeWslForRepo,
  type ProviderLoadActionsModel,
  type TasksWslWake
} from './use-mobile-tasks-provider-load-actions'

export type TaskListReadInput = Pick<
  ProviderLoadActionsModel,
  | 'appliedQuery'
  | 'fetchGitHubItemsPage'
  | 'jiraConnection'
  | 'linearOrderBy'
  | 'linearTeams'
  | 'provider'
  | 'selectedLinearTeamIds'
  | 'selectedLinearWorkspaceId'
> & {
  client: RpcClient
  gitlabFilter?: GitLabFilter
  gitlabView?: GitLabView
  jiraFilter?: JiraIssueFilter
  linearFilter: LinearFilter | 'open'
  // GitHub and GitLab only: the hosted repos the filter covers, already resolved.
  repos: RepoSummary[]
  wakeWslDistro?: TasksWslWake
}

/** Undefined without a narrowing the host can apply; the phone still drops other teams' rows. */
function linearTeamIdsForHost(input: TaskListReadInput): string[] | undefined {
  const { linearTeams, selectedLinearTeamIds: selected } = input
  if (selected.size === 0 || selected.size > LINEAR_ISSUE_LIST_MAX_TEAM_IDS) {
    return undefined
  }
  const allTeams = linearTeams.length > 0 && linearTeams.every((team) => selected.has(team.id))
  return allTeams ? undefined : [...selected]
}

async function readLinearIssueList(input: TaskListReadInput, signal: AbortSignal) {
  const { client, linearFilter, selectedLinearWorkspaceId } = input
  const params = {
    filter: linearFilter,
    limit: LINEAR_LIMIT,
    workspaceId: selectedLinearWorkspaceId ?? undefined
  }
  const teamIds = linearTeamIdsForHost(input)
  const reply = await linearAssignedIssueListRead.request(client, {
    ...params,
    ...(teamIds ? { teamIds } : {})
  })
  const isOpen = linearFilter === 'open'
  if ((isOpen || teamIds) && !reply.ok && reply.error.code === 'invalid_argument') {
    // Older hosts reject the open preset and team ids before querying Linear.
    signal.throwIfAborted()
    return linearAssignedIssueListRead.interpret(
      await linearAssignedIssueListRead.request(client, {
        ...params,
        filter: isOpen ? 'all' : linearFilter
      })
    )
  }
  return linearAssignedIssueListRead.interpret(reply)
}

/** GitHub's first page as a list, or its error when no repo could be read. */
export function githubPageSnapshot(
  page: GitHubItemsPageResult,
  repoCount: number
): TaskListSnapshot {
  if (page.failedRepoIds.length === repoCount) {
    throw new Error(
      page.firstError ??
        translate('tasks.listErrors.loadGitHubTasksFailed', 'Failed to load GitHub tasks')
    )
  }
  // Unread issues have a line of their own, which names their source.
  const named = new Set(page.sourceErrors.map((error) => error.repoId))
  const unnamed = new Set(
    page.unread.flatMap(({ repoId, type }) =>
      type === 'issue' && named.has(repoId) ? [] : [repoId]
    )
  )
  return {
    items: page.items,
    github: {
      sources: page.sourcesByRepoId,
      sourceErrors: page.sourceErrors,
      sourceFallbacks: page.sourceFallbacks,
      countedTotalPages: null
    },
    unread: page.unread,
    incompleteRepoIds: page.incompleteRepoIds,
    pagination: initialGitHubStreamPagination(page.items, repoCount),
    notice: unnamed.size > 0 ? buildPartialRepositoryNotice(unnamed.size, repoCount) : ''
  }
}

/** One list read for the current filter. Stops before the next repo once `signal` aborts (a newer read replaced it). */
export async function readTaskListRows(
  input: TaskListReadInput,
  signal: AbortSignal
): Promise<TaskListSnapshot> {
  const { appliedQuery, client, provider, repos } = input
  const live = () => !signal.aborted
  if (provider === 'jira') {
    const { issues, jqlRejection } = await fetchJiraTaskIssues(client, {
      query: appliedQuery,
      filter: input.jiraFilter ?? 'assigned',
      siteId: input.jiraConnection.selection
    })
    const reason = jqlRejection?.reason ? [jqlRejection.reason] : []
    if (jqlRejection && issues.length === 0) {
      // Why: nothing matched as text either, so Jira's JQL error is the answer, not an empty list.
      throw new Error(
        joinSentences([
          translate(
            'auto.components.taskPageJiraLoadState.jqlFailed',
            "Jira couldn't run this JQL query. Check the syntax and try again."
          ),
          ...reason
        ])
      )
    }
    return {
      items: issues.map(createJiraTask),
      notice: jqlRejection
        ? joinSentences([
            translate(
              'auto.components.TaskPage.jiraTextMatchesNotice',
              "Showing text matches. Jira couldn't run this search as JQL."
            ),
            ...reason
          ])
        : ''
    }
  }
  if (provider === 'linear') {
    const normalizedQuery = appliedQuery.trim()
    const workspaceId = input.selectedLinearWorkspaceId ?? undefined
    const teamIds = linearTeamIdsForHost(input)
    const filter = input.linearFilter
    const collection = normalizedQuery
      ? linearIssueSearchRead.interpret(
          await linearIssueSearchRead.request(client, {
            query: normalizedQuery,
            limit: LINEAR_LIMIT,
            ...(filter === 'open' || filter === 'completed' ? { filter } : {}),
            ...(teamIds ? { teamIds } : {}),
            workspaceId
          })
        )
      : await readLinearIssueList(input, signal)
    const failure = linearIssueListFailure(collection)
    if (failure && collection.items.length === 0) {
      // Nothing was read: reject the read so the cached rows stay as they were while the screen
      // shows the Linear error and Retry.
      throw new Error(failure)
    }
    const issues = collection.items
    const teams = input.selectedLinearTeamIds
    const filtered = teams.size > 0 ? issues.filter((issue) => teams.has(issue.team.id)) : issues
    return {
      items: sortLinearIssues(filtered, input.linearOrderBy).map(createLinearTask),
      // Readable workspaces keep their rows; the unreadable ones stay visible above them.
      ...(failure ? { notice: failure } : {})
    }
  }
  if (provider === 'github') {
    const page = await input.fetchGitHubItemsPage(
      client,
      repos,
      0,
      live,
      input.wakeWslDistro ? { wakeWslDistro: input.wakeWslDistro } : undefined
    )
    return githubPageSnapshot(page, repos.length)
  }
  if (input.gitlabView === 'todos') {
    const repo = repos[0]!
    const reply = await gitlabTodoListRead.request(client, {
      repo: `id:${repo.id}`,
      // Only a Tasks Refresh or Retry may start the host's stopped WSL distro.
      ...(shouldWakeWslForRepo(input.wakeWslDistro, repo.path) ? { wakeWslDistro: true } : {})
    })
    const todos = gitlabTodoListRead.interpret(reply)
    return {
      items: (todos ?? [])
        .map(createGitLabTodoTask)
        .sort((a, b) => taskTime(b.updatedAt) - taskTime(a.updatedAt))
    }
  }
  const results = await mapWithConcurrency(repos, GITHUB_REPO_CONCURRENCY, async (repo) => {
    if (!live()) {
      return { items: [] }
    }
    try {
      const reply = await gitlabWorkItemSearchRead.request(client, {
        repo: `id:${repo.id}`,
        state: input.gitlabFilter ?? 'opened',
        page: 1,
        perPage: GITLAB_PER_PAGE,
        query: appliedQuery.trim() || undefined,
        // Only a Tasks Refresh or Retry may start the host's stopped WSL distro.
        ...(shouldWakeWslForRepo(input.wakeWslDistro, repo.path) ? { wakeWslDistro: true } : {})
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema requires `items` and types each row at `GitLabWorkItem`'s own member types, requiring the ones a consumer reads unguarded; the row builder's own reads are unchanged.
      const envelope = gitlabWorkItemSearchRead.interpret(reply) as {
        items: Omit<GitLabWorkItem, 'repoId' | 'repoName'>[]
        error?: { type?: string; message: string }
      }
      if (envelope.error?.type && envelope.error.type !== 'not_found') {
        return { items: [], error: envelope.error.message }
      }
      return { items: envelope.items.map((item) => createGitLabTask(repo, item)) }
    } catch (err) {
      console.warn(`[mobile tasks] failed to fetch ${provider} work items`, repo.id, err)
      return {
        items: [] as TaskItem[],
        error:
          err instanceof Error
            ? err.message
            : translate('tasks.listErrors.loadGitLabTasksFailed', 'Failed to load GitLab tasks')
      }
    }
  })
  const unread = repos.flatMap((repo, index) =>
    results[index]?.error ? [{ repoId: repo.id }] : []
  )
  if (unread.length === repos.length) {
    throw new Error(
      results.find((result) => result.error)?.error ??
        translate('tasks.listErrors.loadGitLabTasksFailed', 'Failed to load GitLab tasks')
    )
  }
  return {
    items: results
      .flatMap((result) => result.items)
      .map((item) => ({ item, updatedAt: taskTime(item.updatedAt) }))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(({ item }) => item),
    unread,
    notice: unread.length > 0 ? buildPartialRepositoryNotice(unread.length, repos.length) : ''
  }
}
