import { hashKey, skipToken, useQueries, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { persistedHostQueryKey, restoreStoredHostQueries } from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import {
  listTaskSourceRepos,
  reconcileRepoSelection,
  selectGitLabTodoSourceRepo
} from '../repositories/hosted-repo-selection'
import { githubSearchFieldText } from '../screen/github-task-search-field'
import { readTaskList, taskStreamQuery, type TaskListSnapshot } from '../screen-state/task-queries'
import { taskStreamKey, taskStreamStorage } from '../screen-state/task-query-storage'
import type { TasksWslWake } from './github-work-item-list-fetch'
import { planStreamReads, taskListSnapshotFailure } from './task-stream-batch-read'
import { useTaskStreamCacheSync } from './task-stream-cache-sync'
import { streamFailure, useStreamFailures } from './task-stream-failures'
import { useTabSettled } from './use-tab-settled'
import { useTaskSources } from './use-task-sources'
import { readTaskListRows } from './task-list-read'
import { taskStreams, type TaskStream } from './task-streams'
import { taskBaseQuery } from './task-view'
import type { ProviderLoadActionsModel } from './use-mobile-tasks-provider-load-actions'

// Drawn by the screen and read by hand; the meta makes the write-behind keep it.
const STREAM_META = { streamBacked: true, persist: taskStreamStorage.persist }
const NO_TEAMS = new Set<string>()
// Going back to a tab this soon shows what it held; Refresh always reads.
const STREAM_FRESH_MS = 60_000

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
    fetchGitHubItemsBatch,
    fetchGitHubItemsPage,
    githubKind,
    hiddenSources,
    hostId,
    items,
    jiraConnection,
    repoListEnsureLoaded,
    selectedGitLabTodoRepoId,
    selectedLinearTeamIds,
    selectedLinearWorkspaceId,
    selectedRepoIds,
    setItems,
    taskState,
    taskStateHydrated,
    tasksSupported,
    tasksView
  } = model
  const queryClient = useQueryClient()
  const { connectedSources, shownSources } = useTaskSources(model)
  const searchText = githubSearchFieldText(appliedQuery, taskBaseQuery(githubKind, taskState))
  const ready = hiddenSources !== null && tasksView !== 'board'
  // By content, so a filter that another tab reads (a Linear team) does not restart this one's.
  const streamsKey = JSON.stringify(
    ready
      ? taskStreams({
          tab: tasksView,
          state: taskState,
          sources: shownSources,
          searchText: searchText.trim(),
          repoKey: [...selectedRepoIds].sort().join('\n'),
          gitlabInbox: selectedGitLabTodoRepoId,
          jiraSite: jiraConnection.selection,
          linearWorkspace: selectedLinearWorkspaceId,
          linearTeamKey: [...selectedLinearTeamIds].sort().join('\n')
        })
      : []
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the key is these same plain rows, written just above.
  const streams = useMemo(() => JSON.parse(streamsKey) as TaskStream[], [streamsKey])

  const held = useQueries({
    queries: streams.map((stream) => ({
      queryKey: taskStreamKey(hostId, stream.params),
      queryFn: skipToken,
      meta: STREAM_META
    })),
    combine: heldRows
  })
  useEffect(() => {
    const keys = streams
      .map((stream) =>
        persistedHostQueryKey(taskStreamStorage, taskStreamKey(hostId, stream.params))
      )
      .filter((key) => key !== null)
    void restoreStoredHostQueries(queryClient, keys).catch(() => {})
  }, [hostId, queryClient, streams])

  // Reads that failed, by key; one that has rows keeps them.
  const { failures, failuresRef, noteFailure } = useStreamFailures()
  const [reading, setReading] = useState(false)
  const runRef = useRef(0)
  // What a read needs beyond its params, which already change with these.
  const inputs = {
    fetchGitHubItemsBatch,
    fetchGitHubItemsPage,
    jiraConnection,
    selectedGitLabTodoRepoId,
    selectedLinearTeamIds,
    selectedLinearWorkspaceId,
    selectedRepoIds
  }
  const inputsRef = useRef(inputs)
  useLayoutEffect(() => {
    inputsRef.current = inputs
  })
  const [inFlight] = useState(() => new WeakMap<RpcClient, Map<string, Promise<string>>>())
  const { getStreamInvalidationEpoch, invalidateTaskStreams, patchTaskItems } =
    useTaskStreamCacheSync(queryClient, hostId, clientRef, inFlight, setItems)

  /** Reads one stream; resolves to what went wrong, or nothing. */
  const readStream = useCallback(
    async (
      client: RpcClient,
      stream: TaskStream,
      options: { wakeWslDistro?: TasksWslWake }
    ): Promise<string> => {
      const { provider, query, section } = stream
      const startedEpoch = getStreamInvalidationEpoch(provider)
      try {
        const now = inputsRef.current
        const hosted = provider === 'github' || provider === 'gitlab'
        const all = hosted ? await repoListEnsureLoaded() : []
        const inbox = selectGitLabTodoSourceRepo(all, now.selectedGitLabTodoRepoId)
        const repos =
          stream.gitlabView === 'todos'
            ? inbox
              ? [inbox]
              : []
            : listTaskSourceRepos(all, reconcileRepoSelection(all, [...now.selectedRepoIds]))
        const read = async (signal: AbortSignal): Promise<TaskListSnapshot> => {
          if (signal.aborted || getStreamInvalidationEpoch(provider) !== startedEpoch) {
            throw new Error('Aborted')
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
                    gitlabFilter: stream.gitlabFilter,
                    gitlabView: stream.gitlabView,
                    jiraConnection: now.jiraConnection,
                    jiraFilter: stream.jiraFilter,
                    linearFilter: stream.linearFilter ?? 'all',
                    linearOrderBy: 'updated',
                    // Yours are yours in any team; the team filter narrows Issues.
                    selectedLinearTeamIds: section ? NO_TEAMS : now.selectedLinearTeamIds,
                    selectedLinearWorkspaceId: now.selectedLinearWorkspaceId,
                    ...options
                  },
                  signal
                )
          if (signal.aborted || getStreamInvalidationEpoch(provider) !== startedEpoch) {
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
        return taskListSnapshotFailure(snapshot)
      } catch (err) {
        return streamFailure(provider, err)
      }
    },
    [getStreamInvalidationEpoch, hostId, queryClient, repoListEnsureLoaded]
  )

  const readStreams = useCallback(
    async (options: { wakeWslDistro?: TasksWslWake; join?: boolean }): Promise<void> => {
      if (
        streams.length === 0 ||
        !client ||
        connState !== 'connected' ||
        !tasksSupported ||
        !taskStateHydrated
      ) {
        return
      }
      const { join, ...rest } = options
      const run = ++runRef.current
      const reads = inFlight.get(client) ?? new Map<string, Promise<string>>()
      inFlight.set(client, reads)
      setReading(true)
      const planned = planStreamReads({
        client,
        hostId,
        queryClient,
        streams,
        reads,
        failures: failuresRef.current,
        freshMs: STREAM_FRESH_MS,
        join,
        repoListEnsureLoaded,
        getSelectedRepoIds: () => inputsRef.current.selectedRepoIds,
        fetchGitHubItemsPage: (...args) => inputsRef.current.fetchGitHubItemsPage(...args),
        fetchGitHubItemsBatch: (...args) => inputsRef.current.fetchGitHubItemsBatch(...args),
        readStream: (stream) => readStream(client, stream, rest),
        getInvalidationEpoch: getStreamInvalidationEpoch,
        wakeWslDistro: rest.wakeWslDistro
      })
      await Promise.all(
        planned.map(async (entry) => {
          if (entry.skip) {
            return
          }
          const read = entry.start()
          reads.set(entry.key, read)
          const failure = await read
          // A read that a newer one or a mutation replaced has nothing to say.
          if (
            reads.get(entry.key) === read &&
            getStreamInvalidationEpoch(entry.provider) === entry.startedEpoch
          ) {
            reads.delete(entry.key)
            if (clientRef.current === client) {
              noteFailure(entry.key, failure)
            }
          }
        })
      )
      if (runRef.current === run && clientRef.current === client) {
        setReading(false)
      }
    },
    [
      client,
      clientRef,
      connState,
      getStreamInvalidationEpoch,
      hostId,
      inFlight,
      noteFailure,
      queryClient,
      readStream,
      repoListEnsureLoaded,
      streams,
      taskStateHydrated,
      tasksSupported
    ]
  )
  // Stable, so a source connecting does not restart GitHub's list, which refreshes through this.
  const readStreamsRef = useRef(readStreams)
  useLayoutEffect(() => {
    readStreamsRef.current = readStreams
  }, [readStreams])
  const refreshTaskStreams = useCallback(
    (options: { wakeWslDistro?: TasksWslWake; join?: boolean } = {}) =>
      readStreamsRef.current(options),
    []
  )
  useEffect(() => {
    // A source connecting mid-read adds its own; the others' reads carry on.
    void readStreams({ join: true })
    return () => {
      runRef.current += 1
      setReading(false)
    }
  }, [readStreams])

  const streamRows = useMemo<TaskStreamRows[]>(
    () => streams.map((stream, index) => ({ ...stream, items: held[index] ?? [] })),
    [held, streams]
  )
  const failureOf = (stream: TaskStream): string | undefined =>
    failures[hashKey(taskStreamKey(hostId, stream.params))]
  const settled =
    ready && streams.every((stream, index) => held[index] !== undefined || failureOf(stream))
  const streamsSettled = useTabSettled({
    tabKey: `${hostId}\n${tasksView}\n${taskState}\n${tasksView === 'for-you' ? '' : searchText}`,
    live: taskStateHydrated,
    settled,
    hasRows: items.length > 0 || held.some((rows) => rows && rows.length > 0)
  })

  return {
    ...model,
    connectedSources,
    shownSources,
    /** Whether the tab lists GitHub's own pages; For you and a hidden GitHub don't. */
    listsGitHub:
      tasksView === 'board' || (tasksView !== 'for-you' && shownSources.includes('github')),
    searchText,
    streamRows,
    streamsSettled: tasksView === 'board' || streamsSettled,
    streamsReading: reading,
    streamNotice: streams.map(failureOf).find(Boolean) ?? '',
    invalidateTaskStreams,
    refreshTaskStreams,
    patchTaskItems
  }
}

export type TaskStreamsModel = ReturnType<typeof useTaskStreams>

const heldRows = (results: { data: unknown }[]): (TaskItem[] | undefined)[] =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only readTaskList and the schema-checked store write these keys.
  results.map(({ data }) => (data as TaskListSnapshot | undefined)?.items)
