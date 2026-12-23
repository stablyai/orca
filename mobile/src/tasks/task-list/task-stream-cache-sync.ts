import type { QueryClient } from '@tanstack/react-query'
import { useCallback, useRef, type RefObject, type SetStateAction } from 'react'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { hostScopeKey } from '../../query/host-query-key'
import { hostQueryPersistenceOf } from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { sameGitHubTask } from '../item-detail/github-task-identity'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitLabView } from '../mobile-tasks-view-state-types'
import type { TaskListSnapshot } from '../screen-state/task-queries'
import { taskListStorage, taskStreamStorage } from '../screen-state/task-query-storage'

// Records the resolved hosted repo signature behind each live stream snapshot so a reconnect
// or remount within STREAM_FRESH_MS detects stale widened snapshots before skipping reads.
const streamSnapshotSources = new WeakMap<QueryClient, Map<string, string>>()

function streamSnapshotSourcesOf(queryClient: QueryClient): Map<string, string> {
  let map = streamSnapshotSources.get(queryClient)
  if (!map) {
    const entries = new Map<string, string>()
    streamSnapshotSources.set(queryClient, entries)
    queryClient.getQueryCache().subscribe((event) => {
      if (event.type === 'removed') {
        entries.delete(event.query.queryHash)
      }
    })
    map = entries
  }
  return map
}

export function recordStreamSnapshotSource(
  queryClient: QueryClient,
  queryHash: string,
  sourceSignature: string
): void {
  if (!queryClient.getQueryCache().get(queryHash)) {
    streamSnapshotSources.get(queryClient)?.delete(queryHash)
    return
  }
  streamSnapshotSourcesOf(queryClient).set(queryHash, sourceSignature)
}

export function readStreamSnapshotSource(
  queryClient: QueryClient,
  queryHash: string
): string | undefined {
  return streamSnapshotSources.get(queryClient)?.get(queryHash)
}

export function clearStreamSnapshotSource(queryClient: QueryClient, queryHash: string): void {
  streamSnapshotSources.get(queryClient)?.delete(queryHash)
}

export type InvalidateTaskStreamsOptions = {
  provider?: TaskProvider
  gitlabView?: GitLabView
  removed?: TaskItem
  /** False when the connection or host changed mid-mutation, so new-client fetches and screen items stay untouched. */
  activeConnection?: boolean
  /** Reset cached snapshots whose rows came from repos no longer in the resolved selection. */
  resetData?: boolean
}

type ProviderEpochTracker = {
  all: number
  byProvider: Partial<Record<TaskProvider, number>>
  byGitLabView: Partial<Record<GitLabView, number>>
}

export function useTaskStreamCacheSync(
  queryClient: QueryClient,
  hostId: string,
  clientRef: RefObject<RpcClient | null>,
  inFlight: WeakMap<RpcClient, Map<string, Promise<string>>>,
  setItems: (update: SetStateAction<TaskItem[]>) => void
) {
  const epochRef = useRef<ProviderEpochTracker>({ all: 0, byProvider: {}, byGitLabView: {} })

  const getStreamInvalidationEpoch = useCallback(
    (provider: TaskProvider, gitlabView?: GitLabView): number =>
      epochRef.current.all +
      (epochRef.current.byProvider[provider] ?? 0) +
      (provider === 'gitlab' && gitlabView ? (epochRef.current.byGitLabView[gitlabView] ?? 0) : 0),
    []
  )

  const invalidateTaskStreams = useCallback(
    (options: InvalidateTaskStreamsOptions = {}) => {
      const targetProvider =
        options.provider ?? (options.removed ? taskItemProvider(options.removed) : undefined)
      if (options.activeConnection !== false) {
        if (targetProvider === 'gitlab' && options.gitlabView) {
          epochRef.current.byGitLabView[options.gitlabView] =
            (epochRef.current.byGitLabView[options.gitlabView] ?? 0) + 1
        } else if (targetProvider) {
          epochRef.current.byProvider[targetProvider] =
            (epochRef.current.byProvider[targetProvider] ?? 0) + 1
        } else {
          epochRef.current.all += 1
        }
      }
      invalidateCachedTaskStreams(
        queryClient,
        hostId,
        options.activeConnection === false
          ? undefined
          : clientRef.current
            ? inFlight.get(clientRef.current)
            : undefined,
        options.activeConnection === false ? undefined : setItems,
        options
      )
    },
    [clientRef, hostId, inFlight, queryClient, setItems]
  )
  const patchTaskItems = useCallback(
    (update: SetStateAction<TaskItem[]>) => {
      setItems(update)
      if (typeof update === 'function') {
        patchCachedTaskStreams(queryClient, hostId, update)
      }
    },
    [hostId, queryClient, setItems]
  )
  return { getStreamInvalidationEpoch, invalidateTaskStreams, patchTaskItems }
}

/**
 * Drops a closed/merged item from cached task lists and marks matching streams stale so switching
 * back within the freshness window re-reads from the host without flashing the removed row.
 */
export function invalidateCachedTaskStreams(
  queryClient: QueryClient,
  hostId: string,
  reads: Map<string, Promise<string>> | undefined,
  setItems: ((update: SetStateAction<TaskItem[]>) => void) | undefined,
  options: InvalidateTaskStreamsOptions = {}
): void {
  const { removed, activeConnection = true, resetData = false, gitlabView } = options
  const targetProvider = options.provider ?? (removed ? taskItemProvider(removed) : undefined)
  const streamPrefix = [...hostScopeKey(hostId), taskStreamStorage.family]
  const matches = (queryKey: readonly unknown[]) =>
    matchesStreamProvider(queryKey, targetProvider, gitlabView)
  if (activeConnection) {
    const persistence = resetData ? hostQueryPersistenceOf(queryClient, hostId) : undefined
    const matchingStreams = queryClient
      .getQueryCache()
      .findAll({ queryKey: streamPrefix, predicate: (entry) => matches(entry.queryKey) })
    for (const query of matchingStreams) {
      reads?.delete(query.queryHash)
      if (query.state.fetchStatus === 'fetching') {
        void queryClient.cancelQueries(
          { queryKey: query.queryKey, exact: true, fetchStatus: 'fetching' },
          { silent: true }
        )
      }
      if (resetData) {
        streamSnapshotSources.get(queryClient)?.delete(query.queryHash)
        if (taskStreamStorage.persist) {
          persistence?.evict(query.queryKey, taskStreamStorage.persist)
        }
      }
    }
    if (resetData) {
      void queryClient.resetQueries({
        queryKey: streamPrefix,
        predicate: (entry) => matches(entry.queryKey)
      })
      const listPrefix = [...hostScopeKey(hostId), taskListStorage.family]
      // Avoid cancelling an active tasks.list read that isCurrent() still owns; only evict/reset settled entries.
      const settledLists = queryClient.getQueryCache().findAll({
        queryKey: listPrefix,
        predicate: (entry) => matches(entry.queryKey) && entry.state.fetchStatus !== 'fetching'
      })
      for (const query of settledLists) {
        if (taskListStorage.persist) {
          persistence?.evict(query.queryKey, taskListStorage.persist)
        }
      }
      void queryClient.resetQueries({
        queryKey: listPrefix,
        predicate: (entry) => matches(entry.queryKey) && entry.state.fetchStatus !== 'fetching'
      })
    }
  }
  if (removed) {
    setItems?.((current) => {
      const next = current.filter((candidate) => !matchesRemovedTask(candidate, removed))
      return next.length === current.length ? current : next
    })
    dropRemovedFromCacheFamily(queryClient, streamPrefix, matches, removed, activeConnection)
    dropRemovedFromCacheFamily(
      queryClient,
      [...hostScopeKey(hostId), taskListStorage.family],
      matches,
      removed,
      activeConnection
    )
  }
  void queryClient.invalidateQueries({
    queryKey: streamPrefix,
    predicate: (entry) =>
      matches(entry.queryKey) && (activeConnection || entry.state.fetchStatus !== 'fetching'),
    refetchType: 'none'
  })
}

function dropRemovedFromCacheFamily(
  queryClient: QueryClient,
  prefix: readonly unknown[],
  matches: (queryKey: readonly unknown[]) => boolean,
  removed: TaskItem,
  activeConnection: boolean
): void {
  for (const query of queryClient.getQueryCache().findAll({
    queryKey: prefix,
    predicate: (entry) =>
      matches(entry.queryKey) && (activeConnection || entry.state.fetchStatus !== 'fetching')
  })) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only readTaskList and the schema-checked store write these keys.
    const snapshot = query.state.data as TaskListSnapshot | undefined
    const next = withoutTaskItem(snapshot, removed)
    if (next !== undefined) {
      // Ensure updatedAt strictly advances so same-millisecond removals still persist to disk.
      const updatedAt = Math.max(Date.now(), query.state.dataUpdatedAt + 1)
      queryClient.setQueryData(query.queryKey, next, { updatedAt })
    }
  }
}

/** Applies an in-place item patch to cached streams without resetting freshness or invalidation. */
export function patchCachedTaskStreams(
  queryClient: QueryClient,
  hostId: string,
  update: (items: TaskItem[]) => TaskItem[]
): void {
  const streamPrefix = [...hostScopeKey(hostId), taskStreamStorage.family]
  for (const query of queryClient.getQueryCache().findAll({ queryKey: streamPrefix })) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only readTaskList and the schema-checked store write these keys.
    const snapshot = query.state.data as TaskListSnapshot | undefined
    if (!snapshot) {
      continue
    }
    const nextItems = update(snapshot.items)
    if (sameItems(snapshot.items, nextItems)) {
      continue
    }
    const wasInvalidated = query.state.isInvalidated
    const nextSnapshot: TaskListSnapshot = snapshot.github
      ? {
          ...snapshot,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: GitHub snapshots only hold GitHub items and callers preserve provider.
          items: nextItems as Extract<TaskItem, { provider: 'github' }>[]
        }
      : { ...snapshot, items: nextItems }
    queryClient.setQueryData(query.queryKey, nextSnapshot, {
      updatedAt: query.state.dataUpdatedAt
    })
    if (wasInvalidated) {
      void queryClient.invalidateQueries({
        queryKey: query.queryKey,
        exact: true,
        refetchType: 'none'
      })
    }
  }
}

function taskItemProvider(item: TaskItem): TaskProvider {
  return item.provider === 'gitlabTodo' ? 'gitlab' : item.provider
}

function matchesStreamProvider(
  queryKey: readonly unknown[],
  provider?: TaskProvider,
  gitlabView?: GitLabView
): boolean {
  if (!provider && !gitlabView) {
    return true
  }
  const params = queryKey[4]
  if (typeof params !== 'object' || params === null) {
    return false
  }
  if (provider && (!('provider' in params) || params.provider !== provider)) {
    return false
  }
  if (gitlabView && (!('view' in params) || params.view !== gitlabView)) {
    return false
  }
  return true
}

function matchesRemovedTask(candidate: TaskItem, removed: TaskItem): boolean {
  if (candidate.key === removed.key) {
    return true
  }
  if (removed.provider === 'github') {
    return sameGitHubTask(candidate, removed)
  }
  if (removed.provider === 'gitlab' && candidate.provider === 'gitlabTodo') {
    return Boolean(removed.source.url) && candidate.source.targetUrl === removed.source.url
  }
  return false
}

function withoutTaskItem(
  snapshot: TaskListSnapshot | undefined,
  removed: TaskItem
): TaskListSnapshot | undefined {
  if (!snapshot) {
    return undefined
  }
  if (snapshot.github) {
    const items = snapshot.items.filter((candidate) => !matchesRemovedTask(candidate, removed))
    return items.length === snapshot.items.length ? undefined : { ...snapshot, items }
  }
  const items = snapshot.items.filter((candidate) => !matchesRemovedTask(candidate, removed))
  return items.length === snapshot.items.length ? undefined : { ...snapshot, items }
}

function sameItems(a: readonly TaskItem[], b: readonly TaskItem[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index])
}
