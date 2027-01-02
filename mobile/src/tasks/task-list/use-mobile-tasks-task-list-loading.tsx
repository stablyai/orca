import { githubRowsPerRepo, refreshGitHubTasks } from './github-task-order'
import { useQueryClient } from '@tanstack/react-query'
import type { TaskProvider } from '#shared/work-items/task-providers'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { TasksWslWake } from './use-mobile-tasks-provider-load-actions'
import type { TaskStreamsModel } from './use-task-streams'
import { listTaskSourceRepos, reconcileRepoSelection } from '../repositories/hosted-repo-selection'
import { useLateServerGitHubListReload } from './use-task-stream-server-repos-sync'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { readTaskListRows } from './task-list-read'
import { readTaskList, taskListParams } from '../screen-state/task-queries'
import { taskListKey } from '../screen-state/task-query-storage'
import { streamFailure } from './task-stream-failures'
import { useTaskListCache } from './use-task-list-cache'
import {
  activeGitHubListRepoKey,
  buildTaskListIdentity,
  matchesRemovedTask,
  planPostMutationListRefresh,
  type TaskListRefreshTarget
} from './task-stream-state-match'
import { recomputeOn } from '../../hooks/recompute-on'
import { failedWithConnection } from '../../transport/rpc/lost-reply'

/** Whether the list being read is up with pages below the first, read from these same repos. */
function hasMorePagesUp(
  active: { pageCount: number } | null,
  source: ReturnType<ReturnType<typeof useTaskListCache>['beginInFlight']>,
  repos: Parameters<NonNullable<typeof source>['rereads']>[0]
): boolean {
  return active !== null && active.pageCount > 1 && source !== null && source.rereads(repos)
}

/** The rows a finished read puts up. With `keptRowsPerRepo`, GitHub rows loaded past the first page stay. */
function shownTaskRows(
  current: readonly TaskItem[],
  read: Awaited<ReturnType<typeof readTaskListRows>>,
  { keptRowsPerRepo, left }: { keptRowsPerRepo: number | null; left?: TaskItem }
): TaskItem[] {
  const rows =
    read.github && keptRowsPerRepo !== null
      ? refreshGitHubTasks(
          current.filter((item) => item.provider === 'github'),
          read.items,
          keptRowsPerRepo
        )
      : read.items
  return left ? rows.filter((item) => !matchesRemovedTask(item, left)) : rows
}

export function useMobileTasksTaskListLoading(model: TaskStreamsModel) {
  const {
    appliedQuery,
    client,
    clientRef,
    connState,
    countGitHubItemPages,
    fetchGitHubItemsPage,
    githubKind,
    githubMode,
    linearConnected,
    linearFilter,
    linearOrderBy,
    listsGitHub,
    hostId,
    invalidateTaskStreams,
    loadGenerationRef,
    provider,
    refreshTaskStreams,
    repoListEnsureLoaded,
    searchText,
    resetGitHubItemsState,
    selectedLinearTeamIds,
    selectedLinearWorkspaceId,
    selectedRepoIds,
    setError,
    setGithubCountedTotalPages,
    setItems,
    setLoading,
    setRefreshing,
    setTaskListSettled,
    taskStateHydrated,
    tasksSupported
  } = model
  const queryClient = useQueryClient()
  const unsettledLoadRef = useRef(0)
  const [firstPageIncompleteRepoIds, setFirstPageIncompleteRepoIds] = useState<string[]>([])
  const [githubListFailed, setGithubListFailed] = useState(false)
  // The read the loaded pages began with; a re-read that keeps them does not start a new one.
  const pagesGenerationRef = useRef(0)
  // Set once a kept list was re-read: a row that left moved the pages after it up.
  const [githubPagesShifted, setGithubPagesShifted] = useState(false)
  // Tracks an in-flight user wake so a repo-list refresh in the same Refresh does not downgrade it to passive.
  const activeWakeRef = useRef<{ generation: number; wake: TasksWslWake } | null>(null)
  // By content, so re-picking the same repos (a new Set) does not re-read.
  const savedRepoKey = useMemo(() => [...selectedRepoIds].sort().join('\n'), [selectedRepoIds])
  const {
    abandon,
    begin,
    beginInFlight,
    shown,
    settle,
    clearShown,
    cancelRead,
    rememberPageCount,
    isListShown,
    keptListPending,
    revalidating,
    rowsReadAt
  } = useTaskListCache(model, savedRepoKey)
  const effectiveRepoIds = provider === 'github' ? model.effectiveRepoIds : undefined
  const loadTasks = useMemo(
    () =>
      recomputeOn(
        [
          appliedQuery,
          effectiveRepoIds,
          fetchGitHubItemsPage,
          githubKind,
          linearConnected,
          linearFilter,
          linearOrderBy,
          searchText,
          selectedLinearTeamIds,
          selectedLinearWorkspaceId
        ],
        () =>
          async (
            options: {
              silent?: boolean
              wakeWslDistro?: TasksWslWake
              preservePendingWake?: boolean
              /** Re-read after a change to one row: the pages below stay loaded, so the list keeps its place. */
              keepPages?: boolean
              /** Skip still-fresh unaffected streams (e.g. post-mutation refresh). */
              joinStreams?: boolean
              /** The row whose change took it off this list, e.g. a closed issue. */
              left?: TaskItem
            } = {}
          ): Promise<void> => {
            if (!client || connState !== 'connected' || !tasksSupported || !taskStateHydrated) {
              return
            }
            const generation = loadGenerationRef.current + 1
            loadGenerationRef.current = generation
            const isCurrent = () =>
              loadGenerationRef.current === generation && clientRef.current === client
            // After a change to a row, only a tab's own list says which rows belong by their state; a typed search starts over.
            let keepPages = options.keepPages === true && searchText === ''
            if (!listsGitHub) {
              cancelRead()
              settle()
              setItems([])
              resetGitHubItemsState()
              setError('')
              setLoading(false)
              setTaskListSettled(true)
              if (options.silent) {
                // Until it settles, a load that replaces this one clears its spinner.
                unsettledLoadRef.current = generation
                setRefreshing(true)
                await refreshTaskStreams({
                  wakeWslDistro: options.wakeWslDistro,
                  join: options.joinStreams
                })
                if (isCurrent()) {
                  unsettledLoadRef.current = 0
                  setRefreshing(false)
                }
              }
              return
            }
            const streamsRead = options.silent
              ? refreshTaskStreams({
                  wakeWslDistro: options.wakeWslDistro,
                  join: options.joinStreams
                })
              : null
            unsettledLoadRef.current = generation
            const wakeWslDistro =
              options.wakeWslDistro ??
              (options.preservePendingWake ? activeWakeRef.current?.wake : undefined)
            activeWakeRef.current = wakeWslDistro ? { generation, wake: wakeWslDistro } : null
            const requestClient = client
            // Reads only inputs in this callback's dependencies.
            const params = taskListParams(model, savedRepoKey)
            setError('')
            if (options.silent) {
              setRefreshing(true)
            } else {
              begin(params, provider)
            }
            const hosted = provider === 'github'
            const inFlightSource = hosted
              ? beginInFlight(params, savedRepoKey, activeListRef.current?.repos)
              : null
            let dropped = false
            try {
              if (provider !== 'github' || githubMode !== 'items') {
                resetGitHubItemsState()
              }
              // Linear needs repos only for workspace creation, not issue reads.
              const repoListRequest = repoListEnsureLoaded()
              void repoListRequest.catch(() => {})
              const hostedRepos = hosted ? await repoListRequest : []
              if (!isCurrent()) {
                return
              }
              const resolvedRepoIds = reconcileRepoSelection(
                hostedRepos,
                savedRepoKey ? savedRepoKey.split('\n') : []
              )
              const repos = listTaskSourceRepos(hostedRepos, resolvedRepoIds)
              inFlightSource?.setRepos(repos)
              // Project rows match against repos without listing work items; a hosted filter with no repos has nothing to read.
              if (!params || (hosted && repos.length === 0)) {
                setItems([])
                resetGitHubItemsState()
                return
              }
              // After a drop the list is read again under someone who may be pages down it.
              keepPages ||=
                !options.silent && hasMorePagesUp(activeListRef.current, inFlightSource, repos)
              const readRows = (signal: AbortSignal) =>
                readTaskListRows(
                  {
                    ...model,
                    client: requestClient,
                    repos,
                    ...(wakeWslDistro ? { wakeWslDistro } : {})
                  },
                  signal
                )
              const snapshot = await (inFlightSource
                ? inFlightSource.read(requestClient, repos, isCurrent, readRows)
                : readTaskList(queryClient, { hostId, client: requestClient }, params, readRows))
              if (!isCurrent()) {
                return
              }
              keepPages &&= !inFlightSource?.moved(snapshot)
              if (!keepPages) {
                pagesGenerationRef.current = generation
              }
              shown(provider, params, hosted ? repos : undefined, snapshot, keepPages)
              setGithubListFailed(false)
              setItems((current) =>
                shownTaskRows(current, snapshot, {
                  keptRowsPerRepo: keepPages ? githubRowsPerRepo(repos.length) : null,
                  left: options.left
                })
              )
              if (snapshot.github) {
                setGithubPagesShifted(keepPages)
                setFirstPageIncompleteRepoIds(snapshot.incompleteRepoIds ?? [])
                if (resolvedRepoIds.size > 0) {
                  const listKey = taskListKey(hostId, params)
                  void countGitHubItemPages(
                    requestClient,
                    repos,
                    isCurrent,
                    wakeWslDistro ? { wakeWslDistro } : undefined
                  ).then((totalPages) => {
                    if (isCurrent()) {
                      setGithubCountedTotalPages(totalPages)
                      rememberPageCount(listKey, totalPages)
                    }
                  })
                } else {
                  // Do not spend GitHub Search quota on all-repo totals before the user narrows scope.
                  setGithubCountedTotalPages(null)
                }
              }
            } catch (err) {
              dropped = await failedWithConnection(requestClient)
              if (dropped || !isCurrent()) {
                return
              }
              // Rows already up for this list stay under the error.
              if (!isListShown(params)) {
                setItems([])
                resetGitHubItemsState()
              }
              setGithubListFailed(hosted)
              setError(streamFailure(provider, err))
            } finally {
              inFlightSource?.clear()
              if (activeWakeRef.current?.generation === generation) {
                activeWakeRef.current = null
              }
              await streamsRead
              // A dropped read leaves its spinners to the reconnect, which replaces this load.
              if (unsettledLoadRef.current === generation && !dropped) {
                unsettledLoadRef.current = 0
              }
              if (isCurrent() && !dropped) {
                setLoading(false)
                setRefreshing(false)
                settle()
                setTaskListSettled(true)
              }
            }
          }
      ),
    [
      appliedQuery,
      client,
      connState,
      countGitHubItemPages,
      fetchGitHubItemsPage,
      githubKind,
      githubMode,
      hostId,
      isListShown,
      linearConnected,
      linearFilter,
      linearOrderBy,
      begin,
      beginInFlight,
      cancelRead,
      queryClient,
      rememberPageCount,
      setError,
      setGithubCountedTotalPages,
      settle,
      shown,
      repoListEnsureLoaded,
      provider,
      searchText,
      selectedLinearTeamIds,
      selectedLinearWorkspaceId,
      savedRepoKey,
      effectiveRepoIds,
      listsGitHub,
      refreshTaskStreams,
      taskStateHydrated,
      tasksSupported
    ]
  )
  const knownRepos = model.repos ?? model.serverRepoList ?? []
  const activeRepoKey = useMemo(
    () => activeGitHubListRepoKey(knownRepos, savedRepoKey),
    [knownRepos, savedRepoKey]
  )
  const activeListRef = useRef<
    | (TaskListRefreshTarget & {
        loadTasks: typeof loadTasks
        pageCount: number
        params: ReturnType<typeof taskListParams>
      })
    | null
  >(null)
  useLayoutEffect(() => {
    activeListRef.current = {
      ...buildTaskListIdentity(model, savedRepoKey, activeRepoKey),
      loadTasks,
      items: model.items,
      pageCount: model.githubPages.length,
      params: taskListParams(model, savedRepoKey),
      repos: knownRepos,
      githubRepoSources: model.githubRepoSources
    }
    return () => {
      activeListRef.current = null
    }
  })
  const captureTaskListRefresh = useCallback((): ((
    left?: TaskItem,
    provider?: TaskProvider,
    mutatedItem?: TaskItem
  ) => void) => {
    const generation = client?.getGeneration?.()
    const captured = buildTaskListIdentity(
      { listsGitHub, provider, githubKind, githubMode, appliedQuery },
      savedRepoKey,
      activeRepoKey
    )
    return (left, mutatedProvider, mutatedItem) => {
      const sameConnection =
        clientRef.current === client && client?.getGeneration?.() === generation
      invalidateTaskStreams?.({
        provider: mutatedProvider,
        removed: left,
        activeConnection: sameConnection
      })
      const activeList = activeListRef.current
      if (!sameConnection || !activeList) {
        return
      }
      const plan = planPostMutationListRefresh({
        captured,
        current: activeList,
        sameLoader: activeList.loadTasks === loadTasks,
        shownNow: isListShown(activeList.params),
        isLoading: unsettledLoadRef.current !== 0,
        left,
        mutatedProvider,
        mutatedItem
      })
      if (plan.kind === 'reload') {
        void activeList.loadTasks({ ...plan, joinStreams: true })
      } else {
        void refreshTaskStreams({ join: true })
      }
    }
  }, [
    activeRepoKey,
    appliedQuery,
    client,
    clientRef,
    githubKind,
    githubMode,
    invalidateTaskStreams,
    isListShown,
    listsGitHub,
    loadTasks,
    provider,
    refreshTaskStreams,
    savedRepoKey
  ])
  // Abandoning an in-flight load must release its spinners; a successor load in the same commit re-sets them.
  useEffect(
    () => () => {
      loadGenerationRef.current += 1
      activeWakeRef.current = null
      cancelRead()
      if (unsettledLoadRef.current !== 0) {
        unsettledLoadRef.current = 0
        setLoading(false)
        setRefreshing(false)
        abandon()
      }
    },
    [abandon, cancelRead, loadTasks, loadGenerationRef, setLoading, setRefreshing]
  )
  useLateServerGitHubListReload(model, loadTasks, clearShown)
  return {
    ...model,
    loadTasks,
    captureTaskListRefresh,
    firstPageIncompleteRepoIds,
    githubListFailed,
    githubPagesShifted,
    setGithubPagesShifted,
    pagesGenerationRef,
    keptListPending,
    revalidating,
    rowsReadAt
  }
}

export type TaskListLoadingModel = ReturnType<typeof useMobileTasksTaskListLoading>
