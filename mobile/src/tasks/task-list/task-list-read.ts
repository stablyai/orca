import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { fetchJiraTaskIssues } from '../providers/jira/mobile-jira-task-source'
import { readGiteaRepoTasks } from '../providers/gitea/mobile-gitea-task-source'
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
import type { JiraIssueFilter } from '../../../../src/shared/jira/jira-types'
import type { GiteaWorkItemFilter } from '../../../../src/shared/gitea/gitea-types'
import type { GiteaView, GitLabFilter, GitLabView } from '../mobile-tasks-view-state-types'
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
import type { TaskListSnapshot } from '../screen-state/task-queries'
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
  | 'linearFilter'
  | 'linearOrderBy'
  | 'provider'
  | 'selectedLinearTeamIds'
  | 'selectedLinearWorkspaceId'
> & {
  client: RpcClient
  giteaFilter?: GiteaWorkItemFilter
  giteaView?: GiteaView
  gitlabFilter?: GitLabFilter
  gitlabView?: GitLabView
  jiraFilter?: JiraIssueFilter
  // GitHub and GitLab only: the hosted repos the filter covers, already resolved.
  repos: RepoSummary[]
  wakeWslDistro?: TasksWslWake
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
    const issues = normalizedQuery
      ? linearIssueSearchRead.interpret(
          await linearIssueSearchRead.request(client, {
            query: normalizedQuery,
            limit: LINEAR_LIMIT,
            workspaceId
          })
        )
      : linearAssignedIssueListRead.interpret(
          await linearAssignedIssueListRead.request(client, {
            filter: input.linearFilter,
            limit: LINEAR_LIMIT,
            workspaceId
          })
        )
    const teams = input.selectedLinearTeamIds
    const filtered = teams.size > 0 ? issues.filter((issue) => teams.has(issue.team.id)) : issues
    return { items: sortLinearIssues(filtered, input.linearOrderBy).map(createLinearTask) }
  }
  if (provider === 'github') {
    const page = await input.fetchGitHubItemsPage(
      client,
      repos,
      0,
      live,
      input.wakeWslDistro ? { wakeWslDistro: input.wakeWslDistro } : undefined
    )
    const failedCount = page.failedRepoIds.length
    if (failedCount === repos.length) {
      throw new Error(
        page.firstError ??
          translate('tasks.listErrors.loadGitHubTasksFailed', 'Failed to load GitHub tasks')
      )
    }
    return {
      items: page.items,
      github: {
        sources: page.sourcesByRepoId,
        sourceErrors: page.sourceErrors,
        sourceFallbacks: page.sourceFallbacks,
        countedTotalPages: null
      },
      incompleteRepoIds: page.incompleteRepoIds,
      pagination: initialGitHubStreamPagination(page.items, repos.length),
      notice: failedCount > 0 ? buildPartialRepositoryNotice(failedCount, repos.length) : ''
    }
  }
  if (provider === 'gitea') {
    const list = {
      view: input.giteaView ?? 'all',
      filter: input.giteaFilter ?? 'all',
      query: appliedQuery.trim()
    }
    return readEachRepo(
      repos,
      live,
      translate('tasks.taskListRead.giteaLoadFailed', 'Failed to load Gitea tasks'),
      async (repo) => ({ items: await readGiteaRepoTasks(client, repo, list) })
    )
  }
  if (input.gitlabView === 'todos') {
    const repo = repos[0]!
    const reply = await gitlabTodoListRead.request(client, {
      repo: `id:${repo.id}`,
      // Only a Tasks Refresh or Retry may start the host's stopped WSL distro (E9).
      ...(shouldWakeWslForRepo(input.wakeWslDistro, repo.path) ? { wakeWslDistro: true } : {})
    })
    const todos = gitlabTodoListRead.interpret(reply)
    return {
      items: (todos ?? [])
        .map(createGitLabTodoTask)
        .sort((a, b) => taskTime(b.updatedAt) - taskTime(a.updatedAt))
    }
  }
  return readEachRepo(
    repos,
    live,
    translate('tasks.listErrors.loadGitLabTasksFailed', 'Failed to load GitLab tasks'),
    async (repo) => {
      const reply = await gitlabWorkItemSearchRead.request(client, {
        repo: `id:${repo.id}`,
        state: input.gitlabFilter ?? 'opened',
        page: 1,
        perPage: GITLAB_PER_PAGE,
        query: appliedQuery.trim() || undefined,
        // Only a Tasks Refresh or Retry may start the host's stopped WSL distro (E9).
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
    }
  )
}

/** Reads every repo, newest first; fails only when every repo failed, else notes how many did. */
async function readEachRepo(
  repos: RepoSummary[],
  live: () => boolean,
  failedMessage: string,
  readRepo: (repo: RepoSummary) => Promise<{ items: TaskItem[]; error?: string }>
): Promise<TaskListSnapshot> {
  const results = await mapWithConcurrency(repos, GITHUB_REPO_CONCURRENCY, async (repo) => {
    if (!live()) {
      return { items: [] }
    }
    try {
      return await readRepo(repo)
    } catch (err) {
      console.warn('[mobile tasks] failed to fetch work items', repo.id, err)
      return { items: [] as TaskItem[], error: err instanceof Error ? err.message : failedMessage }
    }
  })
  const failedCount = results.filter((result) => result.error).length
  if (failedCount === repos.length) {
    throw new Error(results.find((result) => result.error)?.error ?? failedMessage)
  }
  return {
    items: results
      .flatMap((result) => result.items)
      .map((item) => ({ item, updatedAt: taskTime(item.updatedAt) }))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(({ item }) => item),
    notice: failedCount > 0 ? buildPartialRepositoryNotice(failedCount, repos.length) : ''
  }
}
