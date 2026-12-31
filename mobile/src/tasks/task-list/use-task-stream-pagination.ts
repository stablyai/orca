import { hashKey, type QueryClient } from '@tanstack/react-query'
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { TaskProvider } from '#shared/work-items/task-providers'
import { translate } from '../../i18n/mobile-i18n'
import { holdsRestoredHostQueryData } from '../../query/host-query-persistence'
import { failedWithConnection } from '../../transport/rpc/lost-reply'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { GitLabView } from '../mobile-tasks-view-state-types'
import { taskStreamKey } from '../screen-state/task-query-storage'
import type { GitHubItemsPageResult, TasksWslWake } from './github-work-item-list-fetch'
import type { InvalidateTaskStreamsOptions } from './task-stream-cache-sync'
import { streamFailure } from './task-stream-failures'
import { loadMoreGitHubTaskStreams } from './task-stream-pagination'
import type { TaskStream } from './task-streams'
import type { ProviderLoadActionsModel } from './use-mobile-tasks-provider-load-actions'

type PaginationInputs = {
  fetchGitHubItemsBatch: (
    requestClient: RpcClient,
    queriedRepos: RepoSummary[],
    queries: readonly string[],
    taskPage?: number,
    isCurrent?: () => boolean,
    options?: { wakeWslDistro?: TasksWslWake; perRepoLimit?: number }
  ) => Promise<GitHubItemsPageResult[]>
  fetchGitHubItemsPage: (
    requestClient: RpcClient,
    queriedRepos: RepoSummary[],
    taskPage?: number,
    isCurrent?: () => boolean,
    options?: { wakeWslDistro?: TasksWslWake; query?: string; perRepoLimit?: number }
  ) => Promise<GitHubItemsPageResult>
}

export function useTaskStreamPagination(
  model: Pick<
    ProviderLoadActionsModel,
    | 'client'
    | 'clientRef'
    | 'connState'
    | 'hostId'
    | 'repoListEnsureLoaded'
    | 'taskStateHydrated'
    | 'tasksSupported'
  >,
  args: {
    getInvalidationEpoch: (
      provider: TaskProvider,
      gitlabView?: GitLabView,
      queryHash?: string
    ) => number
    hasMoreByStream: readonly boolean[]
    inputsRef: RefObject<PaginationInputs>
    invalidateCachedStreams: (options?: InvalidateTaskStreamsOptions) => void
    queryClient: QueryClient
    readingRef: RefObject<boolean>
    retainStreamEpochRead: (queryHash: string) => () => void
    streams: readonly TaskStream[]
  }
) {
  const {
    client,
    clientRef,
    connState,
    hostId,
    repoListEnsureLoaded,
    taskStateHydrated,
    tasksSupported
  } = model
  const {
    getInvalidationEpoch,
    hasMoreByStream,
    inputsRef,
    invalidateCachedStreams,
    queryClient,
    readingRef,
    retainStreamEpochRead,
    streams
  } = args
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState('')
  const [loadMoreNotice, setLoadMoreNotice] = useState('')
  const [streamLoadedPages, setStreamLoadedPages] = useState(1)
  const [, setStateVersion] = useState(0)
  const loadMoreRunRef = useRef(0)
  const loadMoreInFlightRef = useRef<Promise<void> | null>(null)
  const loadMoreErrorRef = useRef('')
  const failedReposRef = useRef<Map<string, Set<string>> | null>(null)
  const connStateRef = useRef(connState)
  const streamsHasMore = streams.some((stream, index) => {
    if (stream.provider !== 'github' || !hasMoreByStream[index]) {
      return false
    }
    const queryKey = taskStreamKey(hostId, stream.params)
    const state = queryClient.getQueryState(queryKey)
    return Boolean(
      state && !state.isInvalidated && !holdsRestoredHostQueryData(queryClient, hashKey(queryKey))
    )
  })
  const hasMoreRef = useRef(streamsHasMore)
  useLayoutEffect(() => {
    connStateRef.current = connState
    hasMoreRef.current = streamsHasMore
  })

  const resetLoadMoreState = useCallback(() => {
    loadMoreRunRef.current += 1
    loadMoreInFlightRef.current = null
    loadMoreErrorRef.current = ''
    failedReposRef.current = null
    setLoadingMore(false)
    setLoadMoreError('')
    setLoadMoreNotice('')
    setStreamLoadedPages(1)
  }, [])

  const noteInvalidation = useCallback((provider?: TaskProvider) => {
    if (provider && provider !== 'github') {
      return
    }
    if (
      hasMoreRef.current ||
      loadMoreInFlightRef.current !== null ||
      loadMoreErrorRef.current !== '' ||
      failedReposRef.current !== null
    ) {
      loadMoreErrorRef.current = ''
      failedReposRef.current = null
      setLoadMoreError('')
      setLoadMoreNotice('')
      setStateVersion((version) => version + 1)
    }
  }, [])

  const runLoadMore = useCallback(
    async (retry: boolean): Promise<void> => {
      if (
        streams.length === 0 ||
        !client ||
        connState !== 'connected' ||
        !tasksSupported ||
        !taskStateHydrated ||
        !hasMoreRef.current ||
        readingRef.current ||
        loadMoreInFlightRef.current !== null ||
        (!retry && loadMoreErrorRef.current !== '')
      ) {
        return
      }
      const run = ++loadMoreRunRef.current
      const isRunCurrent = () =>
        loadMoreRunRef.current === run &&
        clientRef.current === client &&
        connStateRef.current === 'connected'
      const retryScope = retry ? (failedReposRef.current ?? undefined) : undefined
      let done!: () => void
      const guard = new Promise<void>((resolve) => {
        done = resolve
      })
      loadMoreInFlightRef.current = guard
      setLoadingMore(true)
      loadMoreErrorRef.current = ''
      setLoadMoreError('')
      setLoadMoreNotice('')
      try {
        const result = await loadMoreGitHubTaskStreams({
          client,
          hostId,
          queryClient,
          streams,
          repoListEnsureLoaded,
          fetchGitHubItemsPage: (...callArgs) =>
            inputsRef.current.fetchGitHubItemsPage(...callArgs),
          fetchGitHubItemsBatch: (...callArgs) =>
            inputsRef.current.fetchGitHubItemsBatch(...callArgs),
          getInvalidationEpoch,
          retainStreamEpochRead,
          isRunCurrent,
          ...(retryScope ? { retryScope } : {}),
          ...(retry ? { wakeWslDistro: true as const } : {})
        })
        const dropped = result.retryableError !== '' && (await failedWithConnection(client))
        if (dropped || !isRunCurrent()) {
          return
        }
        if (!result.hadTargets) {
          failedReposRef.current = null
          setStateVersion((version) => version + 1)
          return
        }
        if (result.anyAdded) {
          setStreamLoadedPages((count) => count + 1)
        }
        failedReposRef.current =
          result.failedReposByStream.size > 0 ? result.failedReposByStream : null
        loadMoreErrorRef.current = result.retryableError
        setLoadMoreError(result.retryableError)
        setLoadMoreNotice(result.notice)
      } catch (err) {
        if (isRunCurrent()) {
          const message =
            err instanceof Error
              ? streamFailure('github', err)
              : translate(
                  'tasks.listErrors.loadMoreGitHubTasksFailed',
                  'Failed to load more GitHub tasks'
                )
          loadMoreErrorRef.current = message
          setLoadMoreError(message)
        }
      } finally {
        if (loadMoreInFlightRef.current === guard) {
          loadMoreInFlightRef.current = null
        }
        if (loadMoreRunRef.current === run && clientRef.current === client) {
          setLoadingMore(false)
        }
        done()
      }
    },
    [
      client,
      clientRef,
      connState,
      getInvalidationEpoch,
      hostId,
      inputsRef,
      queryClient,
      readingRef,
      repoListEnsureLoaded,
      retainStreamEpochRead,
      streams,
      taskStateHydrated,
      tasksSupported
    ]
  )

  const loadMoreTaskStreams = useCallback(() => runLoadMore(false), [runLoadMore])
  const retryLoadMoreTaskStreams = useCallback(() => runLoadMore(true), [runLoadMore])

  const [removedTasks, setRemovedTasks] = useState(0)
  const invalidateTaskStreams = useCallback(
    (options?: InvalidateTaskStreamsOptions) => {
      if (options?.removed) {
        setRemovedTasks((count) => count + 1)
      }
      invalidateCachedStreams(options)
      noteInvalidation(options?.provider)
    },
    [invalidateCachedStreams, noteInvalidation]
  )

  return {
    model: {
      streamsHasMore,
      streamsLoadingMore: loadingMore,
      streamCanRetryLoadMore: Boolean(loadMoreError) && streamsHasMore,
      streamLoadedPages,
      streamLoadMoreNotice: loadMoreError || loadMoreNotice,
      invalidateTaskStreams,
      loadMoreTaskStreams,
      /** Counts the tasks that left their lists by being closed, merged or reopened here. */
      removedTasks,
      retryLoadMoreTaskStreams
    },
    invalidateTaskStreams,
    streamLoadMoreNotice: loadMoreError || loadMoreNotice,
    resetLoadMoreState
  }
}
