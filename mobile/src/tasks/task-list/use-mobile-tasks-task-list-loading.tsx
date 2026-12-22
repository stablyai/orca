import { githubRowsPerRepo, refreshGitHubTasks } from './github-task-order'
import { useQueryClient } from '@tanstack/react-query'
import { translate } from '../../i18n/mobile-i18n'
import { linearIssueReadFailureMessage } from '../../../../src/shared/secure-storage/integration-credential-errors'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { TasksWslWake } from './use-mobile-tasks-provider-load-actions'
import type { TaskStreamsModel } from './use-task-streams'
import { listTaskSourceRepos } from '../repositories/hosted-repo-selection'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { readTaskListRows } from './task-list-read'
import { readTaskList, taskListParams } from '../screen-state/task-queries'
import { taskListKey } from '../screen-state/task-query-storage'
import { useTaskListCache } from './use-task-list-cache'
import { recomputeOn } from '../../hooks/recompute-on'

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
    effectiveRepoIds,
    serverRepoList,
    setError,
    setGithubPages,
    setGithubRepoSources,
    setGithubSourceErrors,
    setGithubSourceFallbacks,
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
  // The read the loaded pages began with; a re-read that keeps them does not start a new one.
  const pagesGenerationRef = useRef(0)
  // Set once a kept list was re-read: a row that left moved the pages after it up.
  const [githubPagesShifted, setGithubPagesShifted] = useState(false)
  // Tracks an in-flight user wake so a repo-list refresh in the same Refresh does not downgrade it to passive.
  const activeWakeRef = useRef<{ generation: number; wake: TasksWslWake } | null>(null)
  const { begin, shown, settle, cancelRead, rememberPageCount, revalidating, rowsReadAt } =
    useTaskListCache(model)
  // By content, so re-picking the same repos (a new Set) does not re-read.
  const savedRepoKey = [...selectedRepoIds].sort().join('\n')
  const loadTasks = useMemo(
    () =>
      recomputeOn(
        [
          appliedQuery,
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
            // Only a tab's own list says which rows belong by their state; a typed search starts over.
            const keepPages = options.keepPages === true && searchText === ''
            if (!keepPages) {
              pagesGenerationRef.current = generation
            }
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
            try {
              if (provider !== 'github' || githubMode !== 'items') {
                resetGitHubItemsState()
              }
              // Linear needs repos only for workspace creation, not issue reads.
              const repoListRequest = repoListEnsureLoaded()
              void repoListRequest.catch(() => {})
              const hosted = provider === 'github'
              const hostedRepos = hosted ? await repoListRequest : []
              if (!isCurrent()) {
                return
              }
              const repos = listTaskSourceRepos(hostedRepos, effectiveRepoIds)
              // Project rows match against repos without listing work items; a hosted filter with no repos has nothing to read.
              if (!params || (hosted && repos.length === 0)) {
                setItems([])
                resetGitHubItemsState()
                return
              }
              const snapshot = await readTaskList(
                queryClient,
                { hostId, client: requestClient },
                params,
                (signal) =>
                  readTaskListRows(
                    {
                      ...model,
                      client: requestClient,
                      repos,
                      ...(wakeWslDistro ? { wakeWslDistro } : {})
                    },
                    signal
                  )
              )
              if (!isCurrent()) {
                return
              }
              shown(provider, params)
              const { github, items: read } = snapshot
              setItems((current) =>
                github && keepPages
                  ? refreshGitHubTasks(
                      current.filter((item) => item.provider === 'github'),
                      snapshot.items,
                      githubRowsPerRepo(repos.length)
                    ).filter((item) => item.key !== options.left?.key)
                  : read
              )
              setError(snapshot.notice ?? '')
              if (snapshot.github) {
                setGithubRepoSources((current) => ({ ...current, ...snapshot.github.sources }))
                setGithubSourceErrors(snapshot.github.sourceErrors)
                setGithubSourceFallbacks(snapshot.github.sourceFallbacks)
                setGithubPages((pages) => [snapshot.items, ...(keepPages ? pages.slice(1) : [])])
                setGithubPagesShifted(keepPages)
                setFirstPageIncompleteRepoIds(snapshot.incompleteRepoIds ?? [])
                if (effectiveRepoIds.size > 0) {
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
              if (!isCurrent()) {
                return
              }
              setItems([])
              resetGitHubItemsState()
              setError(
                provider === 'linear'
                  ? linearIssueReadFailureMessage(err)
                  : err instanceof Error
                    ? err.message
                    : translate('tasks.listErrors.loadTasksFailed', 'Failed to load tasks')
              )
            } finally {
              if (activeWakeRef.current?.generation === generation) {
                activeWakeRef.current = null
              }
              await streamsRead
              if (unsettledLoadRef.current === generation) {
                unsettledLoadRef.current = 0
              }
              if (isCurrent()) {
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
      linearConnected,
      linearFilter,
      linearOrderBy,
      begin,
      cancelRead,
      queryClient,
      rememberPageCount,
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
  const currentLoader = useRef<typeof loadTasks | null>(loadTasks)
  useLayoutEffect(() => {
    currentLoader.current = loadTasks
    return () => {
      currentLoader.current = null
    }
  }, [loadTasks])
  const captureTaskListRefresh = useCallback((): ((
    left?: TaskItem,
    provider?: TaskProvider
  ) => void) => {
    const generation = client?.getGeneration?.()
    return (left, mutatedProvider) => {
      const sameConnection =
        clientRef.current === client && client?.getGeneration?.() === generation
      invalidateTaskStreams?.({
        provider: mutatedProvider,
        removed: left,
        activeConnection: sameConnection
      })
      if (!sameConnection) {
        return
      }
      if (currentLoader.current === loadTasks) {
        void loadTasks({ silent: true, keepPages: true, left, joinStreams: true })
      } else {
        // The user already moved to another tab while the write ran; refresh any newly invalidated streams there.
        void refreshTaskStreams({ join: true })
      }
    }
  }, [client, clientRef, invalidateTaskStreams, loadTasks, refreshTaskStreams])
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
        settle()
      }
    },
    [cancelRead, loadTasks, loadGenerationRef, setLoading, setRefreshing, settle]
  )
  // A server's repos arriving late join a list that covers them all.
  const listedServerReposRef = useRef({ serverRepoList, loadTasks })
  useEffect(() => {
    const prev = listedServerReposRef.current
    listedServerReposRef.current = { serverRepoList, loadTasks }
    if (prev.loadTasks !== loadTasks || connState !== 'connected' || !taskStateHydrated) {
      return
    }
    if (
      prev.serverRepoList !== serverRepoList &&
      effectiveRepoIds.size === 0 &&
      provider === 'github'
    ) {
      void loadTasks({ silent: true, preservePendingWake: true })
    }
  }, [serverRepoList, loadTasks, effectiveRepoIds.size, provider, connState, taskStateHydrated])
  return {
    ...model,
    loadTasks,
    captureTaskListRefresh,
    firstPageIncompleteRepoIds,
    githubPagesShifted,
    setGithubPagesShifted,
    pagesGenerationRef,
    revalidating,
    rowsReadAt
  }
}

export type TaskListLoadingModel = ReturnType<typeof useMobileTasksTaskListLoading>
