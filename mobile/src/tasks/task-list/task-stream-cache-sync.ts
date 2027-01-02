import type { QueryClient } from '@tanstack/react-query'
import { useCallback, type RefObject, type SetStateAction } from 'react'
import type { TaskProvider } from '#shared/work-items/task-providers'
import { hostScopeKey } from '../../query/host-query-key'
import { hostQueryPersistenceOf } from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitLabView } from '../mobile-tasks-view-state-types'
import type { TaskListSnapshot } from '../screen-state/task-queries'
import { taskListStorage, taskStreamStorage } from '../screen-state/task-query-storage'
import {
  matchesRemovedTask,
  queryMatchesRemovedState,
  taskItemProvider,
  taskItemStateBucket,
  type HostedTaskStateBucket
} from './task-stream-state-match'
import { readGitHubListsFresh } from './github-work-item-client-slots'
import { createTaskCacheMatchers } from './hosted-stream-cache-diff'
import { useStreamEpochTracker } from './stream-epoch-tracker'
import { clearStreamSnapshotSource } from './stream-snapshot-sources'

export type InvalidateTaskStreamsOptions = {
  provider?: TaskProvider
  gitlabView?: GitLabView
  /** When set, scope stream invalidation/reset to only these exact query hashes. */
  queryHashes?: ReadonlySet<string>
  /** When set with resetData, scope GitHub tasks.list eviction/reset to only these exact query hashes. */
  listQueryHashes?: ReadonlySet<string>
  removed?: TaskItem
  /** State bucket enforced by the active paged list (`null` for unfiltered/non-GitHub views). */
  activeListState?: HostedTaskStateBucket | null
  /** False when the connection or host changed mid-mutation, so new-client fetches and screen items stay untouched. */
  activeConnection?: boolean
  /** Reset cached snapshots whose rows came from repos no longer in the resolved selection. */
  resetData?: boolean
}

export type ActiveTaskStreamEntry = {
  queryKey: readonly unknown[]
  queryHash: string
}

type TaskStreamCacheSyncOptions = {
  queryClient: QueryClient
  hostId: string
  clientRef: RefObject<RpcClient | null>
  inFlight: WeakMap<RpcClient, Map<string, Promise<string>>>
  setItems: (update: SetStateAction<TaskItem[]>) => void
  activeListStateRef?: RefObject<HostedTaskStateBucket | null>
  activeStreamsRef?: RefObject<readonly ActiveTaskStreamEntry[]>
  onCanceledActiveStreams?: (provider?: TaskProvider) => void
}

export function useTaskStreamCacheSync({
  queryClient,
  hostId,
  clientRef,
  inFlight,
  setItems,
  activeListStateRef,
  activeStreamsRef,
  onCanceledActiveStreams
}: TaskStreamCacheSyncOptions) {
  const { getStreamInvalidationEpoch, bumpInvalidationEpoch, retainStreamEpochRead } =
    useStreamEpochTracker(queryClient)

  const invalidateTaskStreams = useCallback(
    (options: InvalidateTaskStreamsOptions = {}) => {
      const targetProvider =
        options.provider ?? (options.removed ? taskItemProvider(options.removed) : undefined)
      // The host would answer the re-read as before the change.
      if (targetProvider === 'github' && clientRef.current) {
        readGitHubListsFresh(clientRef.current)
      }
      if (options.activeConnection !== false) {
        bumpInvalidationEpoch({
          provider: targetProvider,
          gitlabView: options.gitlabView,
          queryHashes: options.queryHashes
        })
      }
      const { canceledStreamHashes } = invalidateCachedTaskStreams(
        queryClient,
        hostId,
        options.activeConnection === false || !clientRef.current
          ? undefined
          : inFlight.get(clientRef.current),
        options.activeConnection === false ? undefined : setItems,
        activeListStateRef && options.activeListState === undefined
          ? { ...options, activeListState: activeListStateRef.current }
          : options,
        activeStreamsRef?.current
      )
      if (
        options.activeConnection !== false &&
        canceledStreamHashes.size > 0 &&
        activeStreamsRef?.current.some((stream) => canceledStreamHashes.has(stream.queryHash))
      ) {
        onCanceledActiveStreams?.(options.provider)
      }
    },
    [
      activeListStateRef,
      activeStreamsRef,
      bumpInvalidationEpoch,
      clientRef,
      hostId,
      inFlight,
      onCanceledActiveStreams,
      queryClient,
      setItems
    ]
  )
  const patchTaskItems = useCallback(
    (update: SetStateAction<TaskItem[]>) => {
      setItems(update)
      if (typeof update === 'function') {
        patchCachedTaskLists(queryClient, hostId, update)
      }
    },
    [hostId, queryClient, setItems]
  )
  return {
    getStreamInvalidationEpoch,
    invalidateTaskStreams,
    patchTaskItems,
    retainStreamEpochRead
  }
}

/**
 * Drops a closed/merged item from cached task lists and marks matching streams stale so switching
 * back within the freshness window re-reads from the host without flashing the removed row.
 */
function invalidateCachedTaskStreams(
  queryClient: QueryClient,
  hostId: string,
  reads: Map<string, Promise<string>> | undefined,
  setItems: ((update: SetStateAction<TaskItem[]>) => void) | undefined,
  options: InvalidateTaskStreamsOptions = {},
  activeStreams?: readonly ActiveTaskStreamEntry[]
): { canceledStreamHashes: Set<string> } {
  const { removed, activeListState, activeConnection = true, resetData = false } = options
  const targetProvider = options.provider ?? (removed ? taskItemProvider(removed) : undefined)
  const streamPrefix = [...hostScopeKey(hostId), taskStreamStorage.family]
  const listPrefix = [...hostScopeKey(hostId), taskListStorage.family]
  const canceledStreamHashes = new Set<string>()
  const { matches, matchesStream, matchesList } = createTaskCacheMatchers({
    provider: targetProvider,
    gitlabView: options.gitlabView,
    queryHashes: options.queryHashes,
    listQueryHashes: options.listQueryHashes
  })
  if (activeConnection) {
    const persistence = resetData ? hostQueryPersistenceOf(queryClient, hostId) : undefined
    const matchingStreams = queryClient
      .getQueryCache()
      .findAll({ queryKey: streamPrefix, predicate: matchesStream })
    for (const query of matchingStreams) {
      const hadInFlight = reads?.delete(query.queryHash) ?? false
      if (query.state.fetchStatus === 'fetching') {
        canceledStreamHashes.add(query.queryHash)
        void queryClient.cancelQueries(
          { queryKey: query.queryKey, exact: true, fetchStatus: 'fetching' },
          { silent: true }
        )
      } else if (hadInFlight) {
        canceledStreamHashes.add(query.queryHash)
      }
      if (resetData) {
        clearStreamSnapshotSource(queryClient, query.queryHash)
        if (taskStreamStorage.persist) {
          persistence?.evict(query.queryKey, taskStreamStorage.persist)
        }
      }
    }
    if (activeStreams && reads) {
      for (const stream of activeStreams) {
        if (matchesStream(stream) && reads.delete(stream.queryHash)) {
          canceledStreamHashes.add(stream.queryHash)
        }
      }
    }
    if (resetData) {
      if (matchingStreams.length > 0) {
        void queryClient.resetQueries({ queryKey: streamPrefix, predicate: matchesStream })
      }
      // Avoid cancelling an active tasks.list read that isCurrent() still owns; only evict/reset settled entries.
      const settledLists = queryClient.getQueryCache().findAll({
        queryKey: listPrefix,
        predicate: (e) => matchesList(e) && e.state.fetchStatus !== 'fetching'
      })
      for (const query of settledLists) {
        clearStreamSnapshotSource(queryClient, query.queryHash)
        if (taskListStorage.persist) {
          persistence?.evict(query.queryKey, taskListStorage.persist)
        }
      }
      if (settledLists.length > 0) {
        void queryClient.resetQueries({
          queryKey: listPrefix,
          predicate: (e) => matchesList(e) && e.state.fetchStatus !== 'fetching'
        })
      }
    }
  }
  if (removed) {
    const leftBucket = taskItemStateBucket(removed)
    const shouldDropActiveItems =
      leftBucket === null || activeListState === undefined || activeListState === leftBucket
    if (shouldDropActiveItems) {
      setItems?.((current) => {
        const next = current.filter((candidate) => !matchesRemovedTask(candidate, removed))
        return next.length === current.length ? current : next
      })
    }
    const matchesRemovedQuery = (queryKey: readonly unknown[]) =>
      matches(queryKey) && queryMatchesRemovedState(queryKey, leftBucket)
    dropRemovedFromCacheFamily(
      queryClient,
      streamPrefix,
      matchesRemovedQuery,
      removed,
      activeConnection
    )
    dropRemovedFromCacheFamily(
      queryClient,
      listPrefix,
      matchesRemovedQuery,
      removed,
      activeConnection
    )
  }
  const isLiveTarget = (entry: { state: { fetchStatus: string } }) =>
    activeConnection || entry.state.fetchStatus !== 'fetching'
  void queryClient.invalidateQueries({
    queryKey: streamPrefix,
    predicate: (entry) => matchesStream(entry) && isLiveTarget(entry),
    refetchType: 'none'
  })
  void queryClient.invalidateQueries({
    queryKey: listPrefix,
    predicate: (entry) => matchesList(entry) && isLiveTarget(entry),
    refetchType: 'none'
  })
  return { canceledStreamHashes }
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
      // Advance by +1ms rather than Date.now() so removals persist without resetting snapshot age.
      const updatedAt = query.state.dataUpdatedAt > 0 ? query.state.dataUpdatedAt + 1 : Date.now()
      queryClient.setQueryData(query.queryKey, next, { updatedAt })
    }
  }
}

/** Applies an in-place item patch to cached lists without resetting freshness or invalidation. */
function patchCachedTaskLists(
  queryClient: QueryClient,
  hostId: string,
  update: (items: TaskItem[]) => TaskItem[]
): void {
  const cached = [taskStreamStorage.family, taskListStorage.family].flatMap((family) =>
    queryClient.getQueryCache().findAll({ queryKey: [...hostScopeKey(hostId), family] })
  )
  for (const query of cached) {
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

function withoutTaskItem(
  snapshot: TaskListSnapshot | undefined,
  removed: TaskItem
): TaskListSnapshot | undefined {
  if (!snapshot) {
    return undefined
  }
  const keep = (candidate: TaskItem) => !matchesRemovedTask(candidate, removed)
  if (snapshot.github) {
    const items = snapshot.items.filter(keep)
    return items.length === snapshot.items.length ? undefined : { ...snapshot, items }
  }
  const items = snapshot.items.filter(keep)
  return items.length === snapshot.items.length ? undefined : { ...snapshot, items }
}

function sameItems(a: readonly TaskItem[], b: readonly TaskItem[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index])
}
