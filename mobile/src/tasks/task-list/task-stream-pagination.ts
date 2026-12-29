import { hashKey, type QueryClient } from '@tanstack/react-query'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { translate } from '../../i18n/mobile-i18n'
import type { HostQueryKey } from '../../query/host-query-key'
import { holdsRestoredHostQueryData } from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { mapWithConcurrency } from '../item-detail/mobile-tasks-item-mapping'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { GitLabView } from '../mobile-tasks-view-state-types'
import type { TaskListSnapshot } from '../screen-state/task-queries'
import { taskStreamKey } from '../screen-state/task-query-storage'
import type { GitHubItemsPageResult, TasksWslWake } from './github-work-item-list-fetch'
import { GITHUB_REPO_CONCURRENCY } from './mobile-tasks-options'
import {
  groupRepoFetches,
  hasMoreGitHubStreamPages,
  mergeGitHubStreamPageOutcomes,
  type RepoPageOutcome
} from './task-stream-pagination-state'
import type { TaskStream } from './task-streams'

export {
  hasMoreGitHubStreamPages,
  initialGitHubStreamPagination
} from './task-stream-pagination-state'

type StreamPaginationTarget = {
  stream: TaskStream
  queryKey: HostQueryKey
  queryHash: string
  startedEpoch: number
  startedDataUpdatedAt: number
  perRepoLimit: number
  nextPageByRepo: Record<string, number>
}

export type LoadMoreStreamsResult = {
  anyAdded: boolean
  failedReposByStream: Map<string, Set<string>>
  retryableError: string
  notice: string
  hadTargets: boolean
}

function collectPaginationTargets(
  queryClient: QueryClient,
  hostId: string,
  streams: readonly TaskStream[],
  getInvalidationEpoch: (
    provider: TaskProvider,
    gitlabView?: GitLabView,
    queryHash?: string
  ) => number,
  retryScope?: ReadonlyMap<string, ReadonlySet<string>>
): StreamPaginationTarget[] {
  const targets: StreamPaginationTarget[] = []
  for (const stream of streams) {
    if (stream.provider !== 'github') {
      continue
    }
    const queryKey = taskStreamKey(hostId, stream.params)
    const queryHash = hashKey(queryKey)
    const allowedRepos = retryScope ? retryScope.get(queryHash) : undefined
    if (retryScope && (!allowedRepos || allowedRepos.size === 0)) {
      continue
    }
    const state = queryClient.getQueryState(queryKey)
    if (
      !state?.data ||
      state.isInvalidated ||
      state.fetchStatus === 'fetching' ||
      holdsRestoredHostQueryData(queryClient, queryHash)
    ) {
      continue
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only readTaskList and the schema-checked store write these keys.
    const snapshot = state.data as TaskListSnapshot
    if (!snapshot.github || !hasMoreGitHubStreamPages(snapshot.pagination)) {
      continue
    }
    const nextPageByRepo: Record<string, number> = {}
    for (const [repoId, taskPage] of Object.entries(snapshot.pagination!.nextPageByRepo)) {
      if (!allowedRepos || allowedRepos.has(repoId)) {
        nextPageByRepo[repoId] = taskPage
      }
    }
    if (Object.keys(nextPageByRepo).length === 0) {
      continue
    }
    targets.push({
      stream,
      queryKey,
      queryHash,
      startedEpoch: getInvalidationEpoch('github', undefined, queryHash),
      startedDataUpdatedAt: state.dataUpdatedAt,
      perRepoLimit: snapshot.pagination!.perRepoLimit,
      nextPageByRepo
    })
  }
  return targets
}

export async function loadMoreGitHubTaskStreams(args: {
  client: RpcClient
  hostId: string
  queryClient: QueryClient
  streams: readonly TaskStream[]
  repoListEnsureLoaded: () => Promise<RepoSummary[]>
  fetchGitHubItemsPage: (
    requestClient: RpcClient,
    queriedRepos: RepoSummary[],
    taskPage?: number,
    isCurrent?: () => boolean,
    options?: { wakeWslDistro?: TasksWslWake; query?: string; perRepoLimit?: number }
  ) => Promise<GitHubItemsPageResult>
  fetchGitHubItemsBatch: (
    requestClient: RpcClient,
    queriedRepos: RepoSummary[],
    queries: readonly string[],
    taskPage?: number,
    isCurrent?: () => boolean,
    options?: { wakeWslDistro?: TasksWslWake; perRepoLimit?: number }
  ) => Promise<GitHubItemsPageResult[]>
  getInvalidationEpoch: (
    provider: TaskProvider,
    gitlabView?: GitLabView,
    queryHash?: string
  ) => number
  retainStreamEpochRead?: (queryHash: string) => () => void
  isRunCurrent: () => boolean
  retryScope?: ReadonlyMap<string, ReadonlySet<string>>
  wakeWslDistro?: TasksWslWake
}): Promise<LoadMoreStreamsResult> {
  const { client, hostId, queryClient, streams, isRunCurrent, retryScope, wakeWslDistro } = args
  const emptyResult = (hadTargets: boolean): LoadMoreStreamsResult => ({
    anyAdded: false,
    failedReposByStream: new Map(),
    retryableError: '',
    notice: '',
    hadTargets
  })
  const targets = collectPaginationTargets(
    queryClient,
    hostId,
    streams,
    args.getInvalidationEpoch,
    retryScope
  )
  if (targets.length === 0) {
    return emptyResult(false)
  }
  const releaseEpochs = targets.map((target) => args.retainStreamEpochRead?.(target.queryHash))
  try {
    const allRepos = await args.repoListEnsureLoaded()
    if (!isRunCurrent()) {
      return emptyResult(true)
    }
    const repoById = new Map(allRepos.map((repo) => [repo.id, repo]))
    const { groups, missingRepoIdsByTarget } = groupRepoFetches(targets, repoById)

    const outcomesByTarget = new Map<StreamPaginationTarget, RepoPageOutcome[]>()
    if (groups.length > 0) {
      const groupResults = await mapWithConcurrency(
        groups,
        GITHUB_REPO_CONCURRENCY,
        async (group) => {
          if (!isRunCurrent()) {
            return []
          }
          const options = {
            perRepoLimit: group.perRepoLimit,
            ...(wakeWslDistro ? { wakeWslDistro } : {})
          }
          const pages =
            group.entries.length > 1
              ? await args.fetchGitHubItemsBatch(
                  client,
                  [group.repo],
                  group.entries.map((entry) => entry.query),
                  group.taskPage,
                  isRunCurrent,
                  options
                )
              : [
                  await args.fetchGitHubItemsPage(
                    client,
                    [group.repo],
                    group.taskPage,
                    isRunCurrent,
                    {
                      ...options,
                      query: group.entries[0]!.query
                    }
                  )
                ]
          return group.entries.map((entry, index) => ({
            target: entry.target,
            outcome: { repoId: group.repo.id, taskPage: group.taskPage, page: pages[index]! }
          }))
        }
      )
      for (const batch of groupResults) {
        for (const { target, outcome } of batch) {
          const list = outcomesByTarget.get(target) ?? []
          list.push(outcome)
          outcomesByTarget.set(target, list)
        }
      }
    }

    if (!isRunCurrent()) {
      return emptyResult(true)
    }

    let anyAdded = false
    let retryableError = ''
    let windowUnreachablePage: number | null = null
    const failedReposByStream = new Map<string, Set<string>>()

    for (const target of targets) {
      const currentState = queryClient.getQueryState(target.queryKey)
      const streamCurrent =
        isRunCurrent() &&
        args.getInvalidationEpoch('github', undefined, target.queryHash) === target.startedEpoch &&
        currentState !== undefined &&
        !currentState.isInvalidated &&
        currentState.fetchStatus !== 'fetching' &&
        currentState.dataUpdatedAt === target.startedDataUpdatedAt
      if (!streamCurrent) {
        continue
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only readTaskList and the schema-checked store write these keys.
      const currentSnapshot = currentState.data as TaskListSnapshot | undefined
      if (!currentSnapshot?.github) {
        continue
      }
      const merged = mergeGitHubStreamPageOutcomes(
        currentSnapshot,
        target.perRepoLimit,
        outcomesByTarget.get(target) ?? [],
        missingRepoIdsByTarget.get(target) ?? []
      )
      if (merged.nextSnapshot) {
        queryClient.setQueryData(target.queryKey, merged.nextSnapshot, {
          updatedAt: currentState.dataUpdatedAt
        })
      }
      if (merged.failedRepoIds.length > 0) {
        failedReposByStream.set(target.queryHash, new Set(merged.failedRepoIds))
      }
      anyAdded ||= merged.anyAdded
      retryableError ||= merged.retryableError
      if (merged.windowUnreachablePage !== null) {
        windowUnreachablePage =
          windowUnreachablePage === null
            ? merged.windowUnreachablePage
            : Math.min(windowUnreachablePage, merged.windowUnreachablePage)
      }
    }

    const notice =
      !retryableError && windowUnreachablePage !== null
        ? translate(
            'tasks.pagination.pageUnreachable',
            'Page {{page}} is beyond what GitHub search can return.',
            { page: windowUnreachablePage + 1 }
          )
        : ''

    return { anyAdded, failedReposByStream, retryableError, notice, hadTargets: true }
  } finally {
    for (const release of releaseEpochs) {
      release?.()
    }
  }
}
