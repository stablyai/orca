import { hashKey, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect, useRef, type RefObject } from 'react'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import {
  createServerRepoListDiffer,
  parseTaskRepoKey,
  type HostedRepoIndex,
  type HostedSourceRepoChange
} from '../repositories/hosted-repo-selection'
import { taskListKey } from '../screen-state/task-query-storage'
import {
  diffCachedHostedQueries,
  resolveActiveGitHubListReload,
  staleCachedHostedQueries,
  type TargetedHostedSync
} from './hosted-stream-cache-diff'
import { readStreamInFlightSource } from './stream-snapshot-sources'
import {
  readStreamSnapshotSource,
  type InvalidateTaskStreamsOptions
} from './task-stream-cache-sync'
import type { StreamFailureScope } from './task-stream-failures'
import type { ProviderLoadActionsModel } from './use-mobile-tasks-provider-load-actions'

const NO_REPOS: readonly RepoSummary[] = []
const EMPTY_REPO_SELECTION: ReadonlySet<string> = new Set()

export type LastServerRepoListSync = {
  hostId: string
  serverRepoList: readonly RepoSummary[]
  resetListHashes: ReadonlySet<string>
  nextIndex: HostedRepoIndex
  diffSelection: (selectedRepoIds: ReadonlySet<string>) => HostedSourceRepoChange
}

function applyTargetedHostedSync(
  invalidate: (options?: InvalidateTaskStreamsOptions) => void,
  sync: TargetedHostedSync
): void {
  if (sync.resetStreamHashes.size > 0 || sync.resetListHashes.size > 0) {
    invalidate({
      queryHashes: sync.resetStreamHashes,
      listQueryHashes: sync.resetListHashes,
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
): {
  effectiveRepoKey: string
  lastServerRepoSyncRef: RefObject<LastServerRepoListSync | null>
} {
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
  const lastServerRepoSyncRef = useRef<LastServerRepoListSync | null>(null)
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
      lastServerRepoSyncRef.current = null
      return
    }
    // On reconnect/remount within 60s, drop only cached snapshots whose own selection dropped a hosted repo.
    if (!prev.live || prev.client !== client || prev.hostId !== hostId) {
      lastServerRepoSyncRef.current = null
      const stale = staleCachedHostedQueries({
        queryClient,
        hostId,
        repos,
        readSnapshotSource: readStreamSnapshotSource,
        readInFlightSource: readStreamInFlightSource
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
    const differ = createServerRepoListDiffer({
      repos,
      previousServerRepos: prev.serverRepoList,
      nextServerRepos: serverRepoList
    })
    const repoDiffs = new Map<string, HostedSourceRepoChange>()
    const todoDiffs = new Map<string, HostedSourceRepoChange>()
    const diffForRepoKey = (repoKey: string) => {
      let diff = repoDiffs.get(repoKey)
      if (!diff) {
        diff = differ.diffSelection(parseTaskRepoKey(repoKey))
        repoDiffs.set(repoKey, diff)
      }
      return diff
    }
    const diffForInbox = (inboxSource: string) => {
      let diff = todoDiffs.get(inboxSource)
      if (!diff) {
        diff = differ.diffSelection(EMPTY_REPO_SELECTION, inboxSource || null)
        todoDiffs.set(inboxSource, diff)
      }
      return diff
    }
    const sync = diffCachedHostedQueries({
      queryClient,
      hostId,
      nextIndex: differ.nextIndex,
      readSnapshotSource: readStreamSnapshotSource,
      readInFlightSource: readStreamInFlightSource,
      diffForRepoKey,
      diffForInbox
    })
    // Share the pre-clear reset decision and repo index with useLateServerGitHubListReload in the same commit.
    lastServerRepoSyncRef.current = {
      hostId,
      serverRepoList,
      resetListHashes: sync.resetListHashes,
      nextIndex: differ.nextIndex,
      diffSelection: (selection) => differ.diffSelection(selection)
    }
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
      if (
        scope.provider === 'github' ||
        scope.provider === 'gitlab' ||
        scope.provider === 'gitea'
      ) {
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
  return {
    effectiveRepoKey: model.effectiveRepoIds ? [...model.effectiveRepoIds].sort().join('\n') : '',
    lastServerRepoSyncRef
  }
}

// A server's repos arriving late join an unfiltered GitHub list or clear widened local rows before reload.
export function useLateServerGitHubListReload(
  model: ProviderLoadActionsModel & {
    listsGitHub: boolean
    lastServerRepoSyncRef?: RefObject<LastServerRepoListSync | null>
  },
  loadTasks: (options?: {
    silent?: boolean
    preservePendingWake?: boolean
    joinStreams?: boolean
  }) => Promise<void>,
  clearShown: () => void
): void {
  const queryClient = useQueryClient()
  const {
    appliedQuery,
    connState,
    githubKind,
    githubMode,
    hostId,
    lastServerRepoSyncRef,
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
    const savedRepoKey = [...selectedRepoIds].sort().join('\n')
    const activeListHash = hashKey(
      taskListKey(hostId, {
        provider: 'github',
        kind: githubKind,
        query: appliedQuery,
        repos: savedRepoKey
      })
    )
    const lastSync =
      lastServerRepoSyncRef?.current?.hostId === hostId &&
      lastServerRepoSyncRef.current.serverRepoList === serverRepoList
        ? lastServerRepoSyncRef.current
        : null
    const plan = resolveActiveGitHubListReload({
      activeListHash,
      recorded: readStreamSnapshotSource(queryClient, activeListHash),
      inFlight: readStreamInFlightSource(queryClient, activeListHash),
      repos,
      previousServerRepos: prev.serverRepoList,
      nextServerRepos: serverRepoList,
      selectedRepoIds,
      lastSync
    })
    if (plan.kind === 'keep') {
      return
    }
    if (plan.droppedRepos) {
      clearShown()
      setItems([])
      resetGitHubItemsState()
    }
    if (prev.loadTasks === loadTasks) {
      void loadTasks({
        silent: !plan.droppedRepos,
        preservePendingWake: true,
        joinStreams: true
      })
    }
  }, [
    appliedQuery,
    clearShown,
    connState,
    githubKind,
    githubMode,
    hostId,
    lastServerRepoSyncRef,
    listsGitHub,
    loadTasks,
    provider,
    queryClient,
    repos,
    resetGitHubItemsState,
    selectedRepoIds,
    serverRepoList,
    setItems,
    taskStateHydrated
  ])
}
