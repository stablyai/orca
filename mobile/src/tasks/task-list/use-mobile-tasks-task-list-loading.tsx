import { githubRowsPerRepo, refreshGitHubTasks } from './github-task-order'
import { useQueryClient } from '@tanstack/react-query'
import { translate } from '../../i18n/mobile-i18n'
import { linearIssueReadFailureMessage } from '../../../../src/shared/secure-storage/integration-credential-errors'
import type {
  ProviderLoadActionsModel,
  TasksWslWake
} from './use-mobile-tasks-provider-load-actions'
import {
  listTaskSourceRepos,
  selectGitLabTodoSourceRepo
} from '../repositories/hosted-repo-selection'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { readTaskListRows } from './task-list-read'
import { readTaskList, taskListParams } from '../screen-state/task-queries'
import { taskListKey } from '../screen-state/task-query-storage'
import { useTaskListCache } from './use-task-list-cache'
import { recomputeOn } from '../../hooks/recompute-on'

export function useMobileTasksTaskListLoading(model: ProviderLoadActionsModel) {
  const {
    appliedQuery,
    client,
    clientRef,
    connState,
    countGitHubItemPages,
    fetchGitHubItemsPage,
    githubKind,
    githubMode,
    gitlabFilter,
    gitlabView,
    linearConnected,
    jiraConnection,
    jiraFilter,
    linearFilter,
    linearOrderBy,
    hostId,
    loadGenerationRef,
    provider,
    repoListEnsureLoaded,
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
  // Tracks an in-flight user wake so a repo-list refresh in the same Refresh does not downgrade it to passive.
  const activeWakeRef = useRef<{ generation: number; wake: TasksWslWake } | null>(null)
  const lastTodoSourceIdRef = useRef<string | null | undefined>(undefined)
  const {
    begin,
    shown,
    settle,
    cancelRead,
    forgetLastList,
    rememberPageCount,
    revalidating,
    rowsReadAt
  } = useTaskListCache(model)
  const gitlabTodos = provider === 'gitlab' && gitlabView === 'todos'
  const selectedGitLabTodoRepoId = gitlabTodos ? (model.selectedGitLabTodoRepoId ?? null) : null
  const resolvedGitLabTodoSourceId = useMemo(
    () =>
      gitlabTodos
        ? (selectGitLabTodoSourceRepo(model.repos ?? [], selectedGitLabTodoRepoId)?.id ?? null)
        : null,
    [gitlabTodos, model.repos, selectedGitLabTodoRepoId]
  )
  const resolvedTodoSourceIdRef = useRef(resolvedGitLabTodoSourceId)
  useLayoutEffect(() => {
    resolvedTodoSourceIdRef.current = resolvedGitLabTodoSourceId
  }, [resolvedGitLabTodoSourceId])
  const readRepoIds = gitlabTodos ? undefined : effectiveRepoIds
  // By content, so re-picking the same repos (a new Set) does not re-read.
  const savedRepoKey = gitlabTodos ? '' : [...selectedRepoIds].sort().join('\n')
  const loadTasks = useMemo(
    () =>
      recomputeOn(
        [
          appliedQuery,
          fetchGitHubItemsPage,
          gitlabFilter,
          gitlabView,
          githubKind,
          jiraConnection,
          jiraFilter,
          linearConnected,
          linearFilter,
          linearOrderBy,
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
            } = {}
          ): Promise<void> => {
            if (!client || connState !== 'connected' || !tasksSupported || !taskStateHydrated) {
              return
            }
            const generation = loadGenerationRef.current + 1
            loadGenerationRef.current = generation
            unsettledLoadRef.current = generation
            const wakeWslDistro =
              options.wakeWslDistro ??
              (options.preservePendingWake ? activeWakeRef.current?.wake : undefined)
            activeWakeRef.current = wakeWslDistro ? { generation, wake: wakeWslDistro } : null
            const requestClient = client
            const isCurrent = () =>
              loadGenerationRef.current === generation && clientRef.current === requestClient
            // Reads only inputs in this callback's dependencies.
            let params = taskListParams(model, savedRepoKey)
            let provisionalTodoSourceId: string | null = null
            setError('')
            if (options.silent) {
              setRefreshing(true)
            } else if (gitlabTodos) {
              provisionalTodoSourceId = resolvedTodoSourceIdRef.current
              if (provisionalTodoSourceId !== null) {
                params = taskListParams(model, savedRepoKey, provisionalTodoSourceId)
                begin(params, provider)
              } else {
                cancelRead()
                settle()
                setLoading(true)
              }
            } else {
              begin(params, provider)
            }
            try {
              if (provider !== 'github' || githubMode !== 'items') {
                resetGitHubItemsState()
              }
              // Jira/Linear need repos only for workspace creation, not issue reads.
              const repoListRequest = repoListEnsureLoaded()
              void repoListRequest.catch(() => {})
              const hosted = provider === 'github' || provider === 'gitlab'
              const hostedRepos = hosted ? await repoListRequest : []
              if (!isCurrent()) {
                return
              }
              const todoSource = gitlabTodos
                ? selectGitLabTodoSourceRepo(hostedRepos, selectedGitLabTodoRepoId)
                : undefined
              const repos = gitlabTodos
                ? todoSource
                  ? [todoSource]
                  : []
                : readRepoIds
                  ? listTaskSourceRepos(hostedRepos, readRepoIds)
                  : []
              if (gitlabTodos) {
                const resolvedId = todoSource?.id ?? null
                lastTodoSourceIdRef.current = resolvedId
                // Key on the resolved checkout so cached rows never stand in for another account's inbox.
                params = taskListParams(model, savedRepoKey, resolvedId)
                if (
                  !options.silent &&
                  (resolvedId !== provisionalTodoSourceId || resolvedId === null)
                ) {
                  begin(params, provider)
                }
              }
              // Project rows match against repos without listing work items; a hosted filter with no repos has nothing to read.
              if (!params || (hosted && repos.length === 0)) {
                setItems([])
                resetGitHubItemsState()
                if (gitlabTodos && selectedGitLabTodoRepoId !== null) {
                  forgetLastList(provider)
                  setError(
                    translate(
                      'tasks.listErrors.gitlabInboxSourceUnavailable',
                      'Selected inbox source is unavailable.'
                    )
                  )
                }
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
                github && options.keepPages
                  ? refreshGitHubTasks(
                      current.filter((item) => item.provider === 'github'),
                      snapshot.items,
                      githubRowsPerRepo(repos.length)
                    )
                  : read
              )
              setError(snapshot.notice ?? '')
              if (snapshot.github) {
                setGithubRepoSources((current) => ({ ...current, ...snapshot.github.sources }))
                setGithubSourceErrors(snapshot.github.sourceErrors)
                setGithubSourceFallbacks(snapshot.github.sourceFallbacks)
                setGithubPages((pages) => [
                  snapshot.items,
                  ...(options.keepPages ? pages.slice(1) : [])
                ])
                setFirstPageIncompleteRepoIds(snapshot.incompleteRepoIds ?? [])
                if (readRepoIds?.size) {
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
              if (gitlabTodos && lastTodoSourceIdRef.current === undefined) {
                // Allow a later repo-list arrival to recover after an initial repo-list failure.
                lastTodoSourceIdRef.current = null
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
      gitlabFilter,
      gitlabTodos,
      gitlabView,
      githubKind,
      githubMode,
      hostId,
      jiraConnection,
      jiraFilter,
      linearConnected,
      linearFilter,
      linearOrderBy,
      begin,
      cancelRead,
      forgetLastList,
      queryClient,
      rememberPageCount,
      settle,
      shown,
      repoListEnsureLoaded,
      provider,
      selectedGitLabTodoRepoId,
      selectedLinearTeamIds,
      selectedLinearWorkspaceId,
      savedRepoKey,
      readRepoIds,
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
  const captureTaskListRefresh = useCallback(() => {
    const generation = client?.getGeneration?.()
    const loadGeneration = loadGenerationRef.current
    return () => {
      if (
        currentLoader.current === loadTasks &&
        loadGenerationRef.current === loadGeneration &&
        clientRef.current === client &&
        client?.getGeneration?.() === generation
      ) {
        void loadTasks({ silent: true, keepPages: true })
      }
    }
  }, [client, clientRef, loadTasks, loadGenerationRef])
  // Abandoning an in-flight load must release its spinners; a successor load in the same commit re-sets them.
  useEffect(
    () => () => {
      loadGenerationRef.current += 1
      activeWakeRef.current = null
      lastTodoSourceIdRef.current = undefined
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
  // Repo changes reload unfiltered server lists and GitLab Todos whose resolved source shifted after settling.
  const listedServerReposRef = useRef({ serverRepoList, loadTasks })
  useEffect(() => {
    const prev = listedServerReposRef.current
    listedServerReposRef.current = { serverRepoList, loadTasks }
    if (prev.loadTasks !== loadTasks || connState !== 'connected' || !taskStateHydrated) {
      return
    }
    if (gitlabTodos) {
      if (
        lastTodoSourceIdRef.current !== undefined &&
        lastTodoSourceIdRef.current !== resolvedGitLabTodoSourceId
      ) {
        setRefreshing(false)
        void loadTasks({ silent: false })
      }
      return
    }
    if (
      prev.serverRepoList !== serverRepoList &&
      readRepoIds?.size === 0 &&
      (provider === 'github' || provider === 'gitlab')
    ) {
      void loadTasks({ silent: true, preservePendingWake: true })
    }
  }, [
    serverRepoList,
    loadTasks,
    gitlabTodos,
    resolvedGitLabTodoSourceId,
    readRepoIds?.size,
    provider,
    connState,
    setRefreshing,
    taskStateHydrated
  ])
  return {
    ...model,
    loadTasks,
    captureTaskListRefresh,
    firstPageIncompleteRepoIds,
    revalidating,
    rowsReadAt
  }
}

export type TaskListLoadingModel = ReturnType<typeof useMobileTasksTaskListLoading>
