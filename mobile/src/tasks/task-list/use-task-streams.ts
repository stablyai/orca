import { hashKey, useQueries, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { TaskProvider } from '#shared/work-items/task-providers'
import { isJiraAccessRefused } from '#shared/jira/jira-site-access'
import { restoreStoredHostQueries } from '../../query/host-query-persistence'
import { failedWithConnection } from '../../transport/rpc/lost-reply'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { githubSearchFieldText } from '../screen/github-task-search-field'
import { taskStreamKey } from '../screen-state/task-query-storage'
import type { TasksWslWake } from './github-work-item-list-fetch'
import { planStreamReads } from './task-stream-batch-read'
import { readSingleTaskStream } from './task-stream-single-read'
import { type ActiveTaskStreamEntry, useTaskStreamCacheSync } from './task-stream-cache-sync'
import { githubQueryStateBucket, type HostedTaskStateBucket } from './task-stream-state-match'
import { useStreamFailures } from './task-stream-failures'
import { useTaskStreamPagination } from './use-task-stream-pagination'
import { useTaskSources } from './use-task-sources'
import { useTaskStreamServerReposSync } from './use-task-stream-server-repos-sync'
import {
  activeTaskStreamEntries,
  combineHeldTaskStreams,
  persistedTaskStreamKeys,
  serializedTaskStreams,
  taskStreamQueryOptions,
  type TaskStream
} from './task-streams'
import { taskBaseQuery } from './task-view'
import type { ProviderLoadActionsModel } from './use-mobile-tasks-provider-load-actions'

// Going back to a tab this soon shows what it held; Refresh always reads.
const STREAM_FRESH_MS = 60_000

type StreamReadOptions = { wakeWslDistro?: TasksWslWake; join?: boolean; provider?: TaskProvider }

export type TaskStreamRows = TaskStream & { items: TaskItem[] }

/**
 * Every source's rows for the open tab, besides GitHub's own paged list. Each keeps its last rows, so
 * a tab opens on them; until all have some (or failed) the tab waits, so none push rows in above others.
 */
export function useTaskStreams(model: ProviderLoadActionsModel) {
  const {
    appliedQuery,
    client,
    clientRef,
    connState,
    hostId,
    repoListEnsureLoaded,
    taskState,
    taskStateHydrated,
    tasksSupported,
    tasksView
  } = model
  const queryClient = useQueryClient()
  const { connectedSources, shownSources } = useTaskSources(model)
  const searchText = githubSearchFieldText(appliedQuery, taskBaseQuery(model.githubKind, taskState))
  const ready = model.hiddenSources !== null && tasksView !== 'board'
  // By content, so a filter that another tab reads (a Linear team) does not restart this one's.
  const streamsKey = serializedTaskStreams(ready, {
    tab: tasksView,
    state: taskState,
    sources: shownSources,
    searchText,
    selectedRepoIds: model.selectedRepoIds,
    gitlabInbox: model.selectedGitLabTodoRepoId,
    jiraSite: model.jiraConnection.selection,
    linearWorkspace: model.selectedLinearWorkspaceId,
    selectedLinearTeamIds: model.selectedLinearTeamIds
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the key is these same plain rows, written just above.
  const streams = useMemo(() => JSON.parse(streamsKey) as TaskStream[], [streamsKey])

  const held = useQueries({
    queries: taskStreamQueryOptions(hostId, streams),
    combine: useCallback(
      (results: Parameters<typeof combineHeldTaskStreams>[0]) =>
        combineHeldTaskStreams(results, model.githubRepoSources),
      [model.githubRepoSources]
    )
  })
  useEffect(() => {
    void restoreStoredHostQueries(queryClient, persistedTaskStreamKeys(hostId, streams)).catch(
      () => {}
    )
  }, [hostId, queryClient, streams])

  // Reads that failed, by key; one that has rows keeps them.
  const { failures, failuresRef, noteFailure, clearMatchingFailures } = useStreamFailures()
  const [reading, setReading] = useState(false)
  const readingRef = useRef(false)
  const runRef = useRef(0)
  // What a read needs beyond its params, which already change with these.
  const inputs = {
    fetchGitHubItemsBatch: model.fetchGitHubItemsBatch,
    fetchGitHubItemsPage: model.fetchGitHubItemsPage,
    jiraConnection: model.jiraConnection,
    linearTeams: model.linearTeams,
    repos: model.repos ?? model.serverRepoList ?? [],
    selectedGitLabTodoRepoId: model.selectedGitLabTodoRepoId,
    selectedLinearTeamIds: model.selectedLinearTeamIds,
    selectedLinearWorkspaceId: model.selectedLinearWorkspaceId,
    selectedRepoIds: model.selectedRepoIds
  }
  const inputsRef = useRef(inputs)
  useLayoutEffect(() => {
    inputsRef.current = inputs
  })
  const [inFlight] = useState(() => new WeakMap<RpcClient, Map<string, Promise<string>>>())
  const activeListStateRef = useRef<HostedTaskStateBucket | null>(null)
  const activeStreams = useMemo<ActiveTaskStreamEntry[]>(
    () => activeTaskStreamEntries(hostId, streams),
    [hostId, streams]
  )
  const activeStreamsRef = useRef<readonly ActiveTaskStreamEntry[]>(activeStreams)
  useLayoutEffect(() => {
    activeListStateRef.current =
      tasksView !== 'for-you' &&
      tasksView !== 'board' &&
      model.provider === 'github' &&
      model.githubMode === 'items'
        ? githubQueryStateBucket(appliedQuery)
        : null
    activeStreamsRef.current = activeStreams
    return () => {
      activeStreamsRef.current = []
    }
  }, [activeStreams, appliedQuery, model.githubMode, model.provider, tasksView])
  // Stable, so a source connecting does not restart GitHub's list, which refreshes through this.
  const readStreamsRef = useRef<((options: StreamReadOptions) => Promise<void>) | null>(null)
  const joinStreams = useCallback((provider?: TaskProvider) => {
    void readStreamsRef.current?.({
      join: true,
      provider: provider === 'jira' ? provider : undefined
    })
  }, [])
  const {
    getStreamInvalidationEpoch,
    invalidateTaskStreams: invalidateCachedStreams,
    patchTaskItems,
    retainStreamEpochRead
  } = useTaskStreamCacheSync({
    queryClient,
    hostId,
    clientRef,
    inFlight,
    setItems: model.setItems,
    activeListStateRef,
    activeStreamsRef,
    onCanceledActiveStreams: joinStreams
  })
  const pagination = useTaskStreamPagination(model, {
    getInvalidationEpoch: getStreamInvalidationEpoch,
    hasMoreByStream: held.hasMoreByStream,
    inputsRef,
    invalidateCachedStreams,
    queryClient,
    readingRef,
    retainStreamEpochRead,
    streams
  })

  const readStreams = useCallback(
    async (options: StreamReadOptions): Promise<void> => {
      if (
        streams.length === 0 ||
        !client ||
        connState !== 'connected' ||
        !tasksSupported ||
        !taskStateHydrated
      ) {
        return
      }
      const { join, provider, ...rest } = options
      if (provider && !streams.some((stream) => stream.provider === provider)) {
        return
      }
      const run = ++runRef.current
      const reads = inFlight.get(client) ?? new Map<string, Promise<string>>()
      inFlight.set(client, reads)
      readingRef.current = true
      setReading(true)
      const planned = planStreamReads({
        client,
        hostId,
        queryClient,
        // Keep waiting for other pending sources without starting their stale lists.
        streams: provider
          ? streams.filter(
              (stream, index) =>
                stream.provider === provider || reads.has(activeStreams[index]!.queryHash)
            )
          : streams,
        reads,
        failures: failuresRef.current,
        freshMs: STREAM_FRESH_MS,
        join,
        repoListEnsureLoaded,
        getCurrentRepos: () => inputsRef.current.repos,
        getSelectedRepoIds: () => inputsRef.current.selectedRepoIds,
        fetchGitHubItemsPage: (...args) => inputsRef.current.fetchGitHubItemsPage(...args),
        fetchGitHubItemsBatch: (...args) => inputsRef.current.fetchGitHubItemsBatch(...args),
        readStream: (stream) =>
          readSingleTaskStream({
            client,
            hostId,
            queryClient,
            stream,
            repoListEnsureLoaded,
            getInputs: () => inputsRef.current,
            getInvalidationEpoch: getStreamInvalidationEpoch,
            wakeWslDistro: rest.wakeWslDistro
          }),
        getInvalidationEpoch: getStreamInvalidationEpoch,
        wakeWslDistro: rest.wakeWslDistro
      })
      if (!join || planned.some((entry) => !entry.skip && entry.provider === 'github')) {
        pagination.resetLoadMoreState()
      }
      await Promise.all(
        planned.map(async (entry) => {
          if (entry.skip) {
            return
          }
          const releaseEpoch = retainStreamEpochRead(entry.key)
          try {
            const read = entry.start()
            reads.set(entry.key, read)
            const failure = await read
            const dropped = failure !== '' && (await failedWithConnection(client))
            if (reads.get(entry.key) === read) {
              reads.delete(entry.key)
              // A read that a newer one or a mutation replaced, or a drop cut short, has nothing to say.
              if (
                !dropped &&
                getStreamInvalidationEpoch(entry.provider, entry.gitlabView, entry.key) ===
                  entry.startedEpoch &&
                clientRef.current === client
              ) {
                noteFailure(entry.key, failure, entry.failureScope)
              }
            }
          } finally {
            releaseEpoch()
          }
        })
      )
      if (runRef.current === run && clientRef.current === client) {
        readingRef.current = false
        setReading(false)
      }
    },
    [
      activeStreams,
      client,
      clientRef,
      connState,
      getStreamInvalidationEpoch,
      hostId,
      inFlight,
      noteFailure,
      pagination.resetLoadMoreState,
      queryClient,
      repoListEnsureLoaded,
      retainStreamEpochRead,
      streams,
      taskStateHydrated,
      tasksSupported
    ]
  )
  useLayoutEffect(() => {
    readStreamsRef.current = readStreams
    return () => {
      readStreamsRef.current = null
    }
  }, [readStreams])
  const refreshTaskStreams = useCallback(
    (options: { wakeWslDistro?: TasksWslWake; join?: boolean } = {}) =>
      readStreamsRef.current ? readStreamsRef.current(options) : Promise.resolve(),
    []
  )
  const { lastServerRepoSyncRef } = useTaskStreamServerReposSync(
    model,
    queryClient,
    readStreams,
    pagination.invalidateTaskStreams,
    clearMatchingFailures
  )
  useEffect(() => {
    // A source connecting mid-read adds its own; the others' reads carry on.
    void readStreams({ join: true })
    return () => {
      runRef.current += 1
      readingRef.current = false
      setReading(false)
      pagination.resetLoadMoreState()
    }
  }, [pagination.resetLoadMoreState, readStreams])

  const jiraRefused = isJiraAccessRefused(
    model.jiraConnection.sites,
    model.jiraConnection.selection
  )
  const wasJiraRefusedRef = useRef(jiraRefused)
  const { connectJiraAccount: saveJiraLogin } = model
  const connectJiraAccount = useCallback(
    (args: Parameters<typeof saveJiraLogin>[0]) =>
      saveJiraLogin(args, (activeConnection) => {
        invalidateCachedStreams({ provider: 'jira', activeConnection })
        if (activeConnection) {
          // This save already refreshes Jira, even if the status read fails.
          wasJiraRefusedRef.current = false
          joinStreams('jira')
        }
      }),
    [invalidateCachedStreams, joinStreams, saveJiraLogin]
  )
  useEffect(() => {
    // Access can also recover without a save on this phone.
    if (wasJiraRefusedRef.current && !jiraRefused) {
      void readStreamsRef.current?.({ join: true })
    }
    wasJiraRefusedRef.current = jiraRefused
  }, [jiraRefused])

  const streamRows = useMemo<TaskStreamRows[]>(
    () => streams.map((stream, index) => ({ ...stream, items: held.rows[index] ?? [] })),
    [held.rows, streams]
  )
  const failureOf = (stream: TaskStream): string | undefined =>
    failures[hashKey(taskStreamKey(hostId, stream.params))]
  const settled =
    ready && streams.every((stream, index) => held.rows[index] !== undefined || failureOf(stream))
  return {
    ...model,
    ...pagination.model,
    connectJiraAccount,
    connectedSources,
    shownSources,
    /** Whether the tab lists GitHub's own pages; For you and a hidden GitHub don't. */
    listsGitHub:
      tasksView === 'board' || (tasksView !== 'for-you' && shownSources.includes('github')),
    githubRepoSources: held.githubRepoSources,
    searchText,
    streamRows,
    /** Every source has rows or an error, so a tab with none is empty rather than unread. */
    streamsSettled: tasksView === 'board' || settled,
    streamsReading: reading,
    githubStreamFailed: streams.some(
      (stream) => stream.provider === 'github' && failureOf(stream) !== undefined
    ),
    streamNotice: pagination.streamLoadMoreNotice || (streams.map(failureOf).find(Boolean) ?? ''),
    lastServerRepoSyncRef,
    refreshTaskStreams,
    patchTaskItems
  }
}

export type TaskStreamsModel = ReturnType<typeof useTaskStreams>
