import {
  hashKey,
  replaceEqualDeep,
  skipToken,
  useQuery,
  useQueryClient,
  type QueryClient
} from '@tanstack/react-query'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { type HostQueryKey, type HostQueryParams, hostScopeKey } from '../../query/host-query-key'
import { persistedHostQueryKey, restoreStoredHostQueries } from '../../query/host-query-persistence'
import type { TaskRepo } from '#shared/work-items/task-repo-selection'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import {
  hostedReposSignature,
  parseTaskRepoKey,
  taskStreamSourceSignature
} from '../repositories/hosted-repo-selection'
import {
  readTaskList,
  taskListParams,
  taskListQuery,
  type TaskListSnapshot
} from '../screen-state/task-queries'
import { anyRepoMoved } from './keep-unread-rows'
import {
  beginStreamInFlightSource,
  readStreamSnapshotSource,
  recordStreamSnapshotSource
} from './stream-snapshot-sources'
import {
  taskLastListKey,
  taskLastListStorage,
  taskListKey,
  taskListStorage
} from '../screen-state/task-query-storage'
import type { ProviderLoadActionsModel } from './use-mobile-tasks-provider-load-actions'

type TaskListView = Parameters<typeof taskListParams>[0] &
  Pick<
    ProviderLoadActionsModel,
    | 'hostId'
    | 'items'
    | 'resetGitHubItemsState'
    | 'setError'
    | 'setItems'
    | 'setGithubPages'
    | 'setGithubRepoSources'
    | 'setGithubSourceErrors'
    | 'setGithubSourceFallbacks'
    | 'setGithubCountedTotalPages'
    | 'setLoading'
    | 'setTaskListSettled'
    | 'taskUiReady'
  >

// Drawn by the screen, never fetched; the meta makes the write-behind keep it.
const LAST_LIST_META = { streamBacked: true, persist: taskLastListStorage.persist }

/** Lists an earlier launch stored on the phone, handed over once its store answers. */
function useStoredTaskLists(queryClient: QueryClient) {
  // The stored list a read or the not-yet-ready screen is waiting on; any later begin or settle drops it.
  const awaitingStoredRef = useRef<object | null>(null)
  // Calls `paint` with a list an earlier launch stored once the phone's store answers, unless something else landed first.
  const whenStored = useCallback(
    (
      key: HostQueryKey,
      paint: (snapshot: TaskListSnapshot) => void,
      missing?: () => void
    ): object => {
      const awaiting = {}
      awaitingStoredRef.current = awaiting
      const stored = persistedHostQueryKey(taskListStorage, key)
      void restoreStoredHostQueries(queryClient, stored ? [stored] : [])
        .catch(() => {})
        .then(() => {
          const snapshot = queryClient.getQueryData<TaskListSnapshot>(key)
          if (awaitingStoredRef.current !== awaiting) {
            return
          }
          if (snapshot) {
            awaitingStoredRef.current = null
            paint(snapshot)
          } else {
            missing?.()
          }
        })
      return awaiting
    },
    [queryClient]
  )
  return { awaitingStoredRef, whenStored }
}

/** The lists each filter read last, and which of them a read in flight is standing on. */
export function useTaskListCache(view: TaskListView, savedRepoKey: string) {
  const queryClient = useQueryClient()
  const {
    hostId,
    provider,
    resetGitHubItemsState,
    setError,
    setGithubPages,
    setGithubRepoSources,
    setGithubSourceErrors,
    setGithubSourceFallbacks,
    setItems,
    taskUiReady
  } = view
  // Set while kept rows stand in for a read in flight; drives the header's refresh line, not the list spinner.
  const [revalidating, setRevalidating] = useState(false)
  // When the rows on screen were read from the host, possibly at an earlier launch.
  const [rowsReadAt, setRowsReadAt] = useState<number | null>(null)
  // The provider whose rows are on screen, so a provider switch never keeps another provider's rows.
  const shownProviderRef = useRef<string | null>(null)
  // The list the rows on screen were read for; only a re-read of that same list may stand on them.
  const shownListRef = useRef<string | null>(null)
  const [shownList, setShownList] = useState<string | null>(null)
  const noteShownList = useCallback((list: string | null): void => {
    shownListRef.current = list
    setShownList(list)
  }, [])
  const shownRowsRef = useRef(view.items)
  useLayoutEffect(() => {
    shownRowsRef.current = view.items
  }, [view.items])
  const { awaitingStoredRef, whenStored } = useStoredTaskLists(queryClient)
  const { data: lastList } = useQuery<HostQueryParams>({
    queryKey: taskLastListKey(hostId, provider),
    queryFn: skipToken,
    meta: LAST_LIST_META
  })

  // The list's notice and the refresh line belong to a read; the not-ready screen has none out, so draws rows only.
  const paintRows = useCallback(
    (key: HostQueryKey, kept: TaskListSnapshot, provider: string, underRead: boolean): void => {
      shownProviderRef.current = provider
      noteShownList(hashKey(key))
      setRowsReadAt(queryClient.getQueryState(key)?.dataUpdatedAt || null)
      view.setItems(kept.items)
      if (underRead) {
        view.setError(kept.notice ?? '')
      }
      if (kept.github) {
        const { sources } = kept.github
        view.setGithubRepoSources((current) =>
          replaceEqualDeep(current, { ...current, ...sources })
        )
        view.setGithubPages([kept.items])
        view.setGithubSourceErrors(kept.github.sourceErrors)
        view.setGithubSourceFallbacks(kept.github.sourceFallbacks)
        view.setGithubCountedTotalPages(kept.github.countedTotalPages)
      }
      view.setTaskListSettled(true)
      if (underRead) {
        setRevalidating(true)
      }
    },
    [queryClient]
  )

  // Only the open tab says which GitHub list is wanted; Linear's board opens on its last one.
  const openList = provider === 'github' ? taskListParams(view, savedRepoKey) : lastList
  const openListHash = openList && hashKey(taskListKey(hostId, openList))
  // Until Tasks is ready (connecting, offline, or waiting on its first read), the screen shows that list as last read.
  useLayoutEffect(() => {
    if (taskUiReady || !openList) {
      return
    }
    const key = taskListKey(hostId, openList)
    // Rows this document read for it stay; another list's rows give way.
    if (shownRowsRef.current.length > 0 && shownListRef.current === openListHash) {
      return
    }
    const paint = (snapshot: TaskListSnapshot) => paintRows(key, snapshot, provider, false)
    const kept = queryClient.getQueryData<TaskListSnapshot>(key)
    if (kept) {
      awaitingStoredRef.current = null
      paint(kept)
      return
    }
    const awaiting = whenStored(key, paint, () => {
      if (shownRowsRef.current.length > 0) {
        noteShownList(null)
        setItems([])
        resetGitHubItemsState()
      }
    })
    // A tab or host this screen has left no longer wants that list.
    return () => {
      if (awaitingStoredRef.current === awaiting) {
        awaitingStoredRef.current = null
      }
    }
  }, [hostId, openListHash, paintRows, provider, taskUiReady, whenStored])

  // Stops a replaced or abandoned read before its next repo; the kept rows stay as they were.
  const cancelRead = useCallback((): void => {
    void queryClient.cancelQueries(
      { queryKey: [...hostScopeKey(hostId), taskListQuery.family], fetchStatus: 'fetching' },
      { silent: true }
    )
  }, [hostId, queryClient])

  // A read of a list starts on its own rows still shown, else on that filter's kept rows, else the spinner, so a new
  // search never starts on another filter's rows; it is also the list this provider opens on next launch.
  const begin = useCallback(
    (params: HostQueryParams | null, provider: string): void => {
      cancelRead()
      awaitingStoredRef.current = null
      const key = params && taskListKey(hostId, params)
      if (params) {
        queryClient.setQueryData(taskLastListKey(hostId, provider), params)
      }
      const kept = key ? queryClient.getQueryData<TaskListSnapshot>(key) : undefined
      // Kept rows are the first page alone, so a list that is already up stays, with every page read so far.
      if (
        shownRowsRef.current.length > 0 &&
        shownProviderRef.current === provider &&
        (!key || shownListRef.current === hashKey(key))
      ) {
        view.setLoading(false)
        view.setError(kept?.notice ?? '')
        setRevalidating(true)
        return
      }
      if (kept && key) {
        view.setLoading(false)
        paintRows(key, kept, provider, true)
        return
      }
      setRevalidating(false)
      view.setLoading(true)
      if (key) {
        whenStored(key, (snapshot) => {
          view.setLoading(false)
          paintRows(key, snapshot, provider, true)
        })
      }
    },
    [cancelRead, hostId, paintRows, queryClient, whenStored]
  )
  // A read landed and its rows are on screen.
  const shown = useCallback(
    (
      provider: string,
      params: HostQueryParams,
      hostedRepos?: readonly RepoSummary[],
      snapshot?: TaskListSnapshot,
      keepPages = false
    ): void => {
      awaitingStoredRef.current = null
      shownProviderRef.current = provider
      queryClient.setQueryData(taskLastListKey(hostId, provider), params)
      const key = taskListKey(hostId, params)
      const queryHash = hashKey(key)
      noteShownList(queryHash)
      if (hostedRepos !== undefined) {
        recordStreamSnapshotSource(queryClient, queryHash, hostedReposSignature(hostedRepos))
      }
      if (snapshot) {
        setError(snapshot.notice ?? '')
      }
      if (snapshot?.github) {
        const { github } = snapshot
        setGithubRepoSources((current) =>
          replaceEqualDeep(current, { ...current, ...github.sources })
        )
        setGithubSourceErrors(github.sourceErrors)
        setGithubSourceFallbacks(github.sourceFallbacks)
        setGithubPages((pages) => [snapshot.items, ...(keepPages ? pages.slice(1) : [])])
      }
      setRowsReadAt(queryClient.getQueryState(key)?.dataUpdatedAt || null)
    },
    [
      hostId,
      queryClient,
      setError,
      setGithubPages,
      setGithubRepoSources,
      setGithubSourceErrors,
      setGithubSourceFallbacks
    ]
  )
  const settle = useCallback((): void => {
    awaitingStoredRef.current = null
    setRevalidating(false)
  }, [])
  // A read cut short by a drop: the stored list that drop asked for may still be on its way.
  const abandon = useCallback((): void => setRevalidating(false), [])
  // Drops the remembered list identity when a late-arriving server narrows away unrelated local rows.
  const clearShown = useCallback((): void => {
    awaitingStoredRef.current = null
    shownProviderRef.current = null
    noteShownList(null)
    setRevalidating(false)
  }, [])
  // The GitHub page count lands after the rows; keep it with them.
  const rememberPageCount = useCallback(
    (key: HostQueryKey | null, countedTotalPages: number): void => {
      if (key) {
        queryClient.setQueryData<TaskListSnapshot>(
          key,
          (snapshot) =>
            snapshot?.github && { ...snapshot, github: { ...snapshot.github, countedTotalPages } }
        )
      }
    },
    [queryClient]
  )
  const beginInFlight = useCallback(
    (params: HostQueryParams | null, savedRepoKey: string, currentRepos?: readonly TaskRepo[]) => {
      if (!params) {
        return null
      }
      const initialSignature =
        currentRepos && currentRepos.length > 0
          ? taskStreamSourceSignature(currentRepos, parseTaskRepoKey(savedRepoKey), null, false)
          : undefined
      const key = taskListKey(hostId, params)
      const queryHash = hashKey(key)
      const before = queryClient.getQueryData<TaskListSnapshot>(key)?.github?.sources
      const handle = beginStreamInFlightSource(queryClient, queryHash, initialSignature)
      return {
        /** Whether the list on screen was read from these same repos, so its pages line up with this read. */
        rereads: (repos: readonly TaskRepo[]): boolean =>
          shownListRef.current === queryHash &&
          readStreamSnapshotSource(queryClient, queryHash) === hostedReposSignature(repos),
        /** Whether the read's rows come from other places than the ones up, which then can't stay below them. */
        moved: (read: TaskListSnapshot): boolean => anyRepoMoved(before, read.github?.sources),
        setRepos: (repos: readonly TaskRepo[]) => handle.setSource(hostedReposSignature(repos)),
        read: (
          requestClient: RpcClient,
          repos: readonly TaskRepo[],
          isCurrent: () => boolean,
          run: (signal: AbortSignal) => Promise<TaskListSnapshot>
        ) =>
          readTaskList(queryClient, { hostId, client: requestClient }, params, async (signal) => {
            const next = await run(signal)
            if (signal.aborted || !isCurrent()) {
              throw new Error('Aborted')
            }
            recordStreamSnapshotSource(queryClient, queryHash, hostedReposSignature(repos))
            return next
          }),
        clear: handle.clear
      }
    },
    [hostId, queryClient]
  )
  const isListShown = useCallback(
    (params: HostQueryParams | null): boolean =>
      params !== null && shownListRef.current === hashKey(taskListKey(hostId, params)),
    [hostId]
  )
  return {
    revalidating,
    rowsReadAt,
    /** The rows on screen are still another list's; the open one's kept rows replace them. */
    keptListPending: !taskUiReady && openListHash !== shownList,
    begin,
    beginInFlight,
    shown,
    settle,
    abandon,
    clearShown,
    cancelRead,
    rememberPageCount,
    isListShown
  }
}
