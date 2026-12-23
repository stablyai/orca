import type { QueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { hostScopeKey } from '../../query/host-query-key'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import {
  diffServerRepoListChange,
  hasDroppedHostedRepo,
  isWideningFromRecordedSelection,
  taskStreamSourceSignature
} from '../repositories/hosted-repo-selection'
import { taskStreamStorage } from '../screen-state/task-query-storage'
import {
  readStreamSnapshotSource,
  type InvalidateTaskStreamsOptions
} from './task-stream-cache-sync'
import type { StreamFailureScope } from './task-stream-failures'
import type { ProviderLoadActionsModel } from './use-mobile-tasks-provider-load-actions'

const NO_REPOS: readonly RepoSummary[] = []

function staleCachedHostedScopes(
  queryClient: QueryClient,
  hostId: string,
  repos: readonly RepoSummary[],
  selectedRepoIds: ReadonlySet<string>,
  selectedGitLabTodoRepoId: string | null
): { resetGitHub: boolean; resetGitLabProject: boolean; resetGitLabTodos: boolean } {
  const result = { resetGitHub: false, resetGitLabProject: false, resetGitLabTodos: false }
  if (repos.length === 0) {
    return result
  }
  const repoScopeSignature = taskStreamSourceSignature(
    repos,
    selectedRepoIds,
    selectedGitLabTodoRepoId,
    false
  )
  const todoScopeSignature = taskStreamSourceSignature(
    repos,
    selectedRepoIds,
    selectedGitLabTodoRepoId,
    true
  )
  const streamPrefix = [...hostScopeKey(hostId), taskStreamStorage.family]
  for (const query of queryClient.getQueryCache().findAll({ queryKey: streamPrefix })) {
    const recorded = readStreamSnapshotSource(queryClient, query.queryHash)
    if (recorded === undefined) {
      continue
    }
    const params = query.queryKey[4]
    if (typeof params !== 'object' || params === null || !('provider' in params)) {
      continue
    }
    if (
      params.provider === 'github' &&
      !isWideningFromRecordedSelection(recorded, repos, selectedRepoIds) &&
      hasDroppedHostedRepo(recorded, repoScopeSignature)
    ) {
      result.resetGitHub = true
    } else if (params.provider === 'gitlab') {
      const view = 'view' in params ? params.view : undefined
      if (view === 'todos' && hasDroppedHostedRepo(recorded, todoScopeSignature)) {
        result.resetGitLabTodos = true
      } else if (
        view !== 'todos' &&
        !isWideningFromRecordedSelection(recorded, repos, selectedRepoIds) &&
        hasDroppedHostedRepo(recorded, repoScopeSignature)
      ) {
        result.resetGitLabProject = true
      }
    }
  }
  return result
}

// Late server repos can narrow a widened fallback back to selected server projects or add new repos across tabs.
export function useTaskStreamServerReposSync(
  model: ProviderLoadActionsModel,
  queryClient: QueryClient,
  readStreams: (options: { join?: boolean }) => Promise<void>,
  invalidateTaskStreams: (options?: InvalidateTaskStreamsOptions) => void,
  clearMatchingFailures: (matches: (scope: StreamFailureScope) => boolean) => void
): string {
  const {
    client,
    connState,
    hostId,
    repos: modelRepos,
    selectedGitLabTodoRepoId,
    selectedRepoIds,
    serverRepoList: modelServerRepoList,
    taskStateHydrated,
    tasksSupported
  } = model
  const serverRepoList = modelServerRepoList ?? NO_REPOS
  const repos = modelRepos ?? serverRepoList
  const prevRef = useRef({
    client,
    hostId,
    live: false,
    serverRepoList,
    readStreams
  })
  useEffect(() => {
    const live = connState === 'connected' && client !== null && tasksSupported && taskStateHydrated
    const prev = prevRef.current
    prevRef.current = { client, hostId, live, serverRepoList, readStreams }
    if (!live) {
      return
    }
    // On reconnect/remount within 60s, drop any previously widened cached snapshots that no longer match the current server repos.
    if (!prev.live || prev.client !== client || prev.hostId !== hostId) {
      const stale = staleCachedHostedScopes(
        queryClient,
        hostId,
        repos,
        selectedRepoIds,
        selectedGitLabTodoRepoId
      )
      if (stale.resetGitHub) {
        invalidateTaskStreams({ provider: 'github', resetData: true })
      }
      if (stale.resetGitLabProject) {
        invalidateTaskStreams({ provider: 'gitlab', gitlabView: 'project', resetData: true })
      }
      if (stale.resetGitLabTodos) {
        invalidateTaskStreams({ provider: 'gitlab', gitlabView: 'todos', resetData: true })
      }
      if (stale.resetGitHub || stale.resetGitLabProject || stale.resetGitLabTodos) {
        clearMatchingFailures(
          (scope) =>
            (stale.resetGitHub && scope.provider === 'github') ||
            (stale.resetGitLabProject &&
              scope.provider === 'gitlab' &&
              scope.gitlabView !== 'todos') ||
            (stale.resetGitLabTodos && scope.provider === 'gitlab' && scope.gitlabView === 'todos')
        )
      }
      return
    }
    if (prev.serverRepoList === serverRepoList) {
      return
    }
    const diff = diffServerRepoListChange({
      repos,
      previousServerRepos: prev.serverRepoList,
      nextServerRepos: serverRepoList,
      selectedRepoIds,
      selectedGitLabTodoRepoId
    })
    const applyRepoChange = diff.reposChanged && !diff.widenedFromSelection
    if (!applyRepoChange && !diff.gitlabTodoSourceChanged) {
      return
    }
    const resetGitHub = applyRepoChange && diff.droppedRepos
    const resetGitLabProject = applyRepoChange && diff.droppedRepos
    const resetGitLabTodos = diff.gitlabTodoSourceChanged && diff.droppedGitlabTodoSource
    if (applyRepoChange) {
      invalidateTaskStreams({ provider: 'github', resetData: resetGitHub })
      invalidateTaskStreams({
        provider: 'gitlab',
        gitlabView: 'project',
        resetData: resetGitLabProject
      })
    }
    if (diff.gitlabTodoSourceChanged) {
      invalidateTaskStreams({
        provider: 'gitlab',
        gitlabView: 'todos',
        resetData: resetGitLabTodos
      })
    }
    if (resetGitHub || resetGitLabProject || resetGitLabTodos) {
      clearMatchingFailures(
        (scope) =>
          (resetGitHub && scope.provider === 'github') ||
          (resetGitLabProject && scope.provider === 'gitlab' && scope.gitlabView !== 'todos') ||
          (resetGitLabTodos && scope.provider === 'gitlab' && scope.gitlabView === 'todos')
      )
    }
    if (prev.readStreams === readStreams) {
      void readStreams({ join: true })
    }
  }, [
    clearMatchingFailures,
    client,
    connState,
    hostId,
    invalidateTaskStreams,
    queryClient,
    readStreams,
    repos,
    selectedGitLabTodoRepoId,
    selectedRepoIds,
    serverRepoList,
    taskStateHydrated,
    tasksSupported
  ])
  return model.effectiveRepoIds ? [...model.effectiveRepoIds].sort().join('\n') : ''
}

// A server's repos arriving late join an unfiltered GitHub list or clear widened local rows before reload.
export function useLateServerGitHubListReload(
  model: ProviderLoadActionsModel & { listsGitHub: boolean },
  loadTasks: (options?: {
    silent?: boolean
    preservePendingWake?: boolean
    joinStreams?: boolean
  }) => Promise<void>,
  clearShown: () => void
): void {
  const {
    connState,
    githubMode,
    listsGitHub,
    provider,
    repos: modelRepos,
    resetGitHubItemsState,
    selectedRepoIds,
    serverRepoList: modelServerRepoList,
    setItems,
    taskStateHydrated
  } = model
  const serverRepoList = modelServerRepoList ?? NO_REPOS
  const repos = modelRepos ?? serverRepoList
  const prevRef = useRef({ serverRepoList, loadTasks })
  useEffect(() => {
    const prev = prevRef.current
    prevRef.current = { serverRepoList, loadTasks }
    if (
      connState !== 'connected' ||
      !taskStateHydrated ||
      prev.serverRepoList === serverRepoList ||
      !listsGitHub ||
      provider !== 'github' ||
      githubMode !== 'items'
    ) {
      return
    }
    const diff = diffServerRepoListChange({
      repos,
      previousServerRepos: prev.serverRepoList,
      nextServerRepos: serverRepoList,
      selectedRepoIds
    })
    if (!diff.reposChanged || diff.widenedFromSelection) {
      return
    }
    if (diff.droppedRepos) {
      clearShown()
      setItems([])
      resetGitHubItemsState()
    }
    if (prev.loadTasks === loadTasks) {
      void loadTasks({
        silent: !diff.droppedRepos,
        preservePendingWake: true,
        joinStreams: true
      })
    }
  }, [
    clearShown,
    connState,
    githubMode,
    listsGitHub,
    loadTasks,
    provider,
    repos,
    resetGitHubItemsState,
    selectedRepoIds,
    serverRepoList,
    setItems,
    taskStateHydrated
  ])
}
