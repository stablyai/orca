import { hashKey, type QueryClient } from '@tanstack/react-query'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { translate } from '../../i18n/mobile-i18n'
import { hostQueryPersistenceOf } from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { LinearTeam, RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { GitLabView } from '../mobile-tasks-view-state-types'
import type { MobileJiraConnection } from '../providers/jira/jira-mobile-connection'
import {
  hostedReposSignature,
  resolveTaskStreamRepos,
  taskStreamSourceSignature
} from '../repositories/hosted-repo-selection'
import { readTaskList, taskStreamQuery, type TaskListSnapshot } from '../screen-state/task-queries'
import { taskStreamKey, taskStreamStorage } from '../screen-state/task-query-storage'
import type { GitHubItemsPageResult, TasksWslWake } from './github-work-item-list-fetch'
import { readTaskListRows } from './task-list-read'
import { taskListSnapshotFailure } from './task-stream-batch-read'
import {
  beginStreamInFlightSource,
  clearStreamSnapshotSource,
  recordStreamSnapshotSource
} from './stream-snapshot-sources'
import { streamFailure } from './task-stream-failures'
import type { TaskStream } from './task-streams'

const NO_TEAMS = new Set<string>()

class UnavailableGitLabInboxError extends Error {
  constructor() {
    super(
      translate(
        'tasks.listErrors.gitlabInboxSourceUnavailable',
        'Selected inbox source is unavailable.'
      )
    )
    this.name = 'UnavailableGitLabInboxError'
  }
}

export type SingleStreamReadInputs = {
  fetchGitHubItemsPage: (
    requestClient: RpcClient,
    queriedRepos: RepoSummary[],
    taskPage?: number,
    isCurrent?: () => boolean,
    options?: { wakeWslDistro?: TasksWslWake; query?: string }
  ) => Promise<GitHubItemsPageResult>
  jiraConnection: MobileJiraConnection
  linearTeams: LinearTeam[]
  repos?: readonly RepoSummary[]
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
  getInvalidationEpoch: (
    provider: TaskProvider,
    gitlabView?: GitLabView,
    queryHash?: string
  ) => number
  wakeWslDistro?: TasksWslWake
}): Promise<string> {
  const { client, hostId, queryClient, stream } = args
  const { provider, query, section } = stream
  const queryKey = taskStreamKey(hostId, stream.params)
  const queryHash = hashKey(queryKey)
  const startedEpoch = args.getInvalidationEpoch(provider, stream.gitlabView, queryHash)
  const hosted = provider === 'github' || provider === 'gitlab' || provider === 'gitea'
  const isGitLabTodos = provider === 'gitlab' && stream.gitlabView === 'todos'
  const initialInputs = hosted ? args.getInputs() : null
  const initialRepos = initialInputs?.repos
  const initialSignature =
    initialInputs && initialRepos && initialRepos.length > 0
      ? taskStreamSourceSignature(
          initialRepos,
          initialInputs.selectedRepoIds,
          isGitLabTodos ? (stream.gitlabInbox ?? null) : initialInputs.selectedGitLabTodoRepoId,
          isGitLabTodos
        )
      : undefined
  const inFlightSource = hosted
    ? beginStreamInFlightSource(queryClient, queryHash, initialSignature)
    : null
  let resolvedSignature = ''
  try {
    const read = async (signal: AbortSignal): Promise<TaskListSnapshot> => {
      const stale = () =>
        signal.aborted ||
        args.getInvalidationEpoch(provider, stream.gitlabView, queryHash) !== startedEpoch
      if (stale()) {
        throw new Error('Aborted')
      }
      const now = args.getInputs()
      const all = hosted ? await args.repoListEnsureLoaded() : []
      if (stale()) {
        throw new Error('Aborted')
      }
      const gitlabTodoRepoId = isGitLabTodos
        ? (stream.gitlabInbox ?? null)
        : now.selectedGitLabTodoRepoId
      const repos = hosted
        ? resolveTaskStreamRepos(all, now.selectedRepoIds, gitlabTodoRepoId, isGitLabTodos)
        : []
      resolvedSignature = hosted ? hostedReposSignature(repos) : ''
      if (hosted) {
        inFlightSource?.setSource(resolvedSignature)
      }
      if (isGitLabTodos && gitlabTodoRepoId !== null && repos.length === 0) {
        throw new UnavailableGitLabInboxError()
      }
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
                giteaFilter: stream.giteaFilter,
                giteaView: stream.giteaView,
                gitlabFilter: stream.gitlabFilter,
                gitlabView: stream.gitlabView,
                jiraConnection: now.jiraConnection,
                jiraFilter: stream.jiraFilter,
                linearFilter: stream.linearFilter ?? 'all',
                linearOrderBy: 'updated',
                linearTeams: now.linearTeams,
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
      if (hosted) {
        recordStreamSnapshotSource(queryClient, queryHash, resolvedSignature)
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
    return taskListSnapshotFailure(snapshot)
  } catch (err) {
    if (err instanceof UnavailableGitLabInboxError) {
      if (
        args.getInvalidationEpoch(provider, stream.gitlabView, queryHash) === startedEpoch &&
        queryClient.getQueryState(queryKey)?.fetchStatus !== 'fetching'
      ) {
        clearStreamSnapshotSource(queryClient, queryHash)
        if (taskStreamStorage.persist) {
          hostQueryPersistenceOf(queryClient, hostId)?.evict(queryKey, taskStreamStorage.persist)
        }
        await queryClient.resetQueries({ queryKey, exact: true })
      }
      return err.message
    }
    return streamFailure(provider, err)
  } finally {
    inFlightSource?.clear()
  }
}
