import { hashKey, type QueryClient } from '@tanstack/react-query'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { GitLabView } from '../mobile-tasks-view-state-types'
import type { MobileJiraConnection } from '../providers/jira/jira-mobile-connection'
import { hostedReposSignature, resolveTaskStreamRepos } from '../repositories/hosted-repo-selection'
import { readTaskList, taskStreamQuery, type TaskListSnapshot } from '../screen-state/task-queries'
import { taskStreamKey } from '../screen-state/task-query-storage'
import type { GitHubItemsPageResult, TasksWslWake } from './github-work-item-list-fetch'
import { readTaskListRows } from './task-list-read'
import { taskListSnapshotFailure } from './task-stream-batch-read'
import { recordStreamSnapshotSource } from './task-stream-cache-sync'
import { streamFailure } from './task-stream-failures'
import type { TaskStream } from './task-streams'

const NO_TEAMS = new Set<string>()

export type SingleStreamReadInputs = {
  fetchGitHubItemsPage: (
    requestClient: RpcClient,
    queriedRepos: RepoSummary[],
    taskPage?: number,
    isCurrent?: () => boolean,
    options?: { wakeWslDistro?: TasksWslWake; query?: string }
  ) => Promise<GitHubItemsPageResult>
  jiraConnection: MobileJiraConnection
  selectedGitLabTodoRepoId: string | null
  selectedLinearTeamIds: Set<string>
  selectedLinearWorkspaceId: string | null
  selectedRepoIds: ReadonlySet<string>
}

/** Reads one stream; resolves to what went wrong, or nothing. */
export async function readSingleTaskStream(args: {
  client: RpcClient
  hostId: string
  queryClient: QueryClient
  stream: TaskStream
  repoListEnsureLoaded: () => Promise<RepoSummary[]>
  getInputs: () => SingleStreamReadInputs
  getInvalidationEpoch: (provider: TaskProvider, gitlabView?: GitLabView) => number
  wakeWslDistro?: TasksWslWake
}): Promise<string> {
  const { client, hostId, queryClient, stream } = args
  const { provider, query, section } = stream
  const startedEpoch = args.getInvalidationEpoch(provider, stream.gitlabView)
  const hosted = provider === 'github' || provider === 'gitlab'
  let resolvedSignature = ''
  try {
    const read = async (signal: AbortSignal): Promise<TaskListSnapshot> => {
      const stale = () =>
        signal.aborted || args.getInvalidationEpoch(provider, stream.gitlabView) !== startedEpoch
      if (stale()) {
        throw new Error('Aborted')
      }
      const now = args.getInputs()
      const all = hosted ? await args.repoListEnsureLoaded() : []
      if (stale()) {
        throw new Error('Aborted')
      }
      const repos = hosted
        ? resolveTaskStreamRepos(
            all,
            now.selectedRepoIds,
            now.selectedGitLabTodoRepoId,
            stream.gitlabView === 'todos'
          )
        : []
      resolvedSignature = hosted ? hostedReposSignature(repos) : ''
      const snapshot =
        hosted && repos.length === 0
          ? { items: [] }
          : await readTaskListRows(
              {
                client,
                repos,
                provider,
                appliedQuery: query,
                fetchGitHubItemsPage: (requestClient, queried, page, isCurrent, extra) =>
                  now.fetchGitHubItemsPage(requestClient, queried, page, isCurrent, {
                    ...extra,
                    query
                  }),
                gitlabFilter: stream.gitlabFilter,
                gitlabView: stream.gitlabView,
                jiraConnection: now.jiraConnection,
                jiraFilter: stream.jiraFilter,
                linearFilter: stream.linearFilter ?? 'all',
                linearOrderBy: 'updated',
                // Yours are yours in any team; the team filter narrows Issues.
                selectedLinearTeamIds: section ? NO_TEAMS : now.selectedLinearTeamIds,
                selectedLinearWorkspaceId: now.selectedLinearWorkspaceId,
                ...(args.wakeWslDistro ? { wakeWslDistro: args.wakeWslDistro } : {})
              },
              signal
            )
      if (stale()) {
        throw new Error('Aborted')
      }
      return snapshot
    }
    const snapshot = await readTaskList(
      queryClient,
      { hostId, client },
      stream.params,
      read,
      taskStreamQuery
    )
    if (hosted && args.getInvalidationEpoch(provider, stream.gitlabView) === startedEpoch) {
      recordStreamSnapshotSource(
        queryClient,
        hashKey(taskStreamKey(hostId, stream.params)),
        resolvedSignature
      )
    }
    return taskListSnapshotFailure(snapshot)
  } catch (err) {
    return streamFailure(provider, err)
  }
}
