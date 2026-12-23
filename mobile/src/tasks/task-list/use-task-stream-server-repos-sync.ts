import type { QueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import {
  diffServerRepoListChange,
  parseTaskRepoKey,
  type HostedSourceRepoChange
} from '../repositories/hosted-repo-selection'
import {
  diffCachedHostedQueries,
  staleCachedHostedQueries,
  type TargetedHostedSync
} from './hosted-stream-cache-diff'
import {
  readStreamSnapshotSource,
  type InvalidateTaskStreamsOptions
} from './task-stream-cache-sync'
import type { StreamFailureScope } from './task-stream-failures'
import type { ProviderLoadActionsModel } from './use-mobile-tasks-provider-load-actions'

const NO_REPOS: readonly RepoSummary[] = []
const EMPTY_REPO_SELECTION: ReadonlySet<string> = new Set()

function applyTargetedHostedSync(
  invalidate: (options?: InvalidateTaskStreamsOptions) => void,
  sync: TargetedHostedSync
): void {
  if (sync.resetStreamHashes.size > 0 || sync.resetGitHubListRepoKeys.size > 0) {
    invalidate({
      queryHashes: sync.resetStreamHashes,
      listRepoKeys: sync.resetGitHubListRepoKeys,
      resetData: true
    })
  }
  if (sync.invalidateStreamHashes.size > 0) {
    invalidate({ queryHashes: sync.invalidateStreamHashes, resetData: false })
  }
}

// Late server repos can narrow a widened fallback back to selected server projects or add new repos across tabs.
export function useTaskStreamServerReposSync(
  model: ProviderLoadActionsModel,
  queryClient: QueryClient,
  readStreams: (options: { join?: boolean }) => Promise<void>,
  invalidateTaskStreams: (options?: InvalidateTaskStreamsOptions) => void,
  clearMatchingFailures: (matches: (scope: StreamFailureScope, key: string) => boolean) => void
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
    // On reconnect/remount within 60s, drop only cached snapshots whose own selection dropped a hosted repo.
    if (!prev.live || prev.client !== client || prev.hostId !== hostId) {
      const stale = staleCachedHostedQueries({
        queryClient,
        hostId,
        repos,
        readSnapshotSource: readStreamSnapshotSource
      })
      applyTargetedHostedSync(invalidateTaskStreams, stale)
      if (stale.resetStreamHashes.size > 0) {
        clearMatchingFailures((_scope, key) => stale.resetStreamHashes.has(key))
      }
      return
    }
    if (prev.serverRepoList === serverRepoList) {
      return
    }
    const repoDiffs = new Map<string, HostedSourceRepoChange>()
    const todoDiffs = new Map<string, HostedSourceRepoChange>()
    const diffForRepoKey = (repoKey: string) => {
      let diff = repoDiffs.get(repoKey)
      if (!diff) {
        diff = diffServerRepoListChange({
          repos,
          previousServerRepos: prev.serverRepoList,
          nextServerRepos: serverRepoList,
          selectedRepoIds: parseTaskRepoKey(repoKey)
        })
        repoDiffs.set(repoKey, diff)
      }
      return diff
    }
    const diffForInbox = (inboxSource: string) => {
      let diff = todoDiffs.get(inboxSource)
      if (!diff) {
        diff = diffServerRepoListChange({
          repos,
          previousServerRepos: prev.serverRepoList,
          nextServerRepos: serverRepoList,
          selectedRepoIds: EMPTY_REPO_SELECTION,
          selectedGitLabTodoRepoId: inboxSource || null
        })
        todoDiffs.set(inboxSource, diff)
      }
      return diff
    }
    const sync = diffCachedHostedQueries({
      queryClient,
      hostId,
      diffForRepoKey,
      diffForInbox
    })
    applyTargetedHostedSync(invalidateTaskStreams, sync)
    clearMatchingFailures((scope, key) => {
      if (sync.resetStreamHashes.has(key)) {
        return true
      }
      if (scope.provider === 'gitlab' && scope.gitlabView === 'todos') {
        return (
          scope.inboxSource !== undefined && diffForInbox(scope.inboxSource).gitlabTodoSourceChanged
        )
      }
      if (scope.provider === 'github' || scope.provider === 'gitlab') {
        if (scope.repoKey === undefined) {
          return false
        }
        const diff = diffForRepoKey(scope.repoKey)
        return diff.reposChanged && !diff.widenedFromSelection && diff.droppedRepos
      }
      return false
    })
    const currentRepoDiff = diffForRepoKey([...selectedRepoIds].sort().join('\n'))
    const currentTodoDiff = diffForInbox(selectedGitLabTodoRepoId ?? '')
    const currentChanged =
      (currentRepoDiff.reposChanged && !currentRepoDiff.widenedFromSelection) ||
      currentTodoDiff.gitlabTodoSourceChanged
    if (currentChanged && prev.readStreams === readStreams) {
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
