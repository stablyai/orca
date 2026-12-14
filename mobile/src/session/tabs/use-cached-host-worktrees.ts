import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { hashKey, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { parseExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import {
  homeWorktreeCountsKey,
  HOST_LIST_TARGET,
  hostWorktreeCatalogQuery,
  NO_HOST_LIST_INPUT
} from '../../host-screen/catalog/host-list-queries'
import { hostQueryOptions, useHostQuery } from '../../query/host-query'
import { hostQueryKey, type HostQueryTarget } from '../../query/host-query-key'
import { useRouteShown } from '../../navigation/route-shown'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { subscribeSharedClientEvents } from '../../transport/connection/shared-client-events'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { WorktreeCatalogSnapshot } from '../../worktree/catalog/worktree-catalog-snapshot-client'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import {
  collectKnownWorkspaceRoots,
  EMPTY_WORKSPACE_ROOTS
} from '../native-chat/links/known-workspace-roots'

// Server-scoped worktree catalogs are kept in memory only; nothing restores them from disk.
const { persist: _serverCatalogPersist, ...SERVER_WORKTREE_CATALOG_QUERY } =
  hostWorktreeCatalogQuery

/**
 * The host list's workspace catalog as cached, never fetched: a session's first paint must not wait
 * behind worktree.ps. Each reader subscribes on its own, so a catalog change redraws only it, and
 * not while its screen is under another.
 */
export function useCachedHostWorktrees(hostId: string): readonly Worktree[] | undefined {
  const shown = useRouteShown()
  const { data } = useHostQuery(
    hostWorktreeCatalogQuery,
    { hostId, client: null },
    HOST_LIST_TARGET,
    NO_HOST_LIST_INPUT,
    { enabled: false, subscribed: shown }
  )
  return data?.worktrees
}

/** Observes cached host or Home catalog rows without creating a QueryObserver that overwrites query options. */
function useCachedCatalogWorktrees(
  queryClient: QueryClient,
  hostId: string,
  target: HostQueryTarget,
  includeHomeFallback: boolean,
  hasScope: boolean,
  subscribed: boolean
): readonly Worktree[] | undefined {
  const catalogKey = useMemo(
    () => hostQueryKey(hostId, hostWorktreeCatalogQuery.family, target, NO_HOST_LIST_INPUT),
    [hostId, target]
  )
  const catalogHash = useMemo(
    () => (hasScope && hostId ? hashKey(catalogKey) : ''),
    [hasScope, hostId, catalogKey]
  )
  const homeHash = useMemo(
    () => (hasScope && hostId && includeHomeFallback ? hashKey(homeWorktreeCountsKey(hostId)) : ''),
    [hasScope, hostId, includeHomeFallback]
  )
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!subscribed || !catalogHash) {
        return () => {}
      }
      return queryClient.getQueryCache().subscribe((event) => {
        if (
          event.query.queryHash === catalogHash ||
          (homeHash && event.query.queryHash === homeHash)
        ) {
          onStoreChange()
        }
      })
    },
    [queryClient, subscribed, catalogHash, homeHash]
  )
  const getSnapshot = useCallback((): readonly Worktree[] | undefined => {
    if (!catalogHash) {
      return undefined
    }
    return (
      queryClient.getQueryData<WorktreeCatalogSnapshot>(catalogKey)?.worktrees ??
      (includeHomeFallback
        ? queryClient.getQueryData<{ catalog?: WorktreeCatalogSnapshot }>(
            homeWorktreeCountsKey(hostId)
          )?.catalog?.worktrees
        : undefined)
    )
  }, [queryClient, hostId, catalogKey, catalogHash, includeHomeFallback])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** Refreshes the shared delta catalog on host change events, stream gaps, or absent/stale cache. */
function subscribeCatalogRootRefresh(
  queryClient: QueryClient,
  hostId: string,
  target: HostQueryTarget,
  includeHomeFallback: boolean,
  client: RpcClient
): () => void {
  const catalogQuery = includeHomeFallback
    ? hostWorktreeCatalogQuery
    : SERVER_WORKTREE_CATALOG_QUERY
  const catalogKey = hostQueryKey(hostId, catalogQuery.family, target, NO_HOST_LIST_INPUT)
  const catalogHash = hashKey(catalogKey)
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight = false
  let pendingAfterInFlight = false
  const refreshCatalog = (): void => {
    if (disposed || client.getState() !== 'connected') {
      return
    }
    const existing = queryClient.getQueryCache().find({ queryKey: catalogKey, exact: true })
    // Wide layouts keep the host list subscribed, so host-event-router already refreshes it.
    if (existing?.isActive()) {
      return
    }
    if (inFlight) {
      pendingAfterInFlight = true
      return
    }
    const wasAlreadyFetching = existing?.state.fetchStatus === 'fetching'
    inFlight = true
    void queryClient
      .fetchQuery({
        ...hostQueryOptions(catalogQuery, client, hostId, target, NO_HOST_LIST_INPUT),
        staleTime: 0
      })
      .catch(() => {})
      .finally(() => {
        inFlight = false
        if ((wasAlreadyFetching || pendingAfterInFlight) && !disposed) {
          pendingAfterInFlight = false
          scheduleRefresh()
        }
      })
  }
  const scheduleRefresh = (): void => {
    if (disposed) {
      return
    }
    if (inFlight) {
      pendingAfterInFlight = true
      return
    }
    if (timer !== null) {
      return
    }
    const existing = queryClient.getQueryCache().find({ queryKey: catalogKey, exact: true })
    const floorMs = catalogQuery.signal?.floorMs ?? 0
    const lastReadAt =
      existing?.state.fetchStatus === 'fetching'
        ? Date.now()
        : Math.max(existing?.state.dataUpdatedAt ?? 0, existing?.state.errorUpdatedAt ?? 0)
    const waitMs = Math.max(0, lastReadAt + floorMs - Date.now())
    if (waitMs === 0) {
      refreshCatalog()
      return
    }
    timer = setTimeout(() => {
      timer = null
      refreshCatalog()
    }, waitMs)
  }
  const existing = queryClient.getQueryCache().find({ queryKey: catalogKey, exact: true })
  const homeExisting = includeHomeFallback
    ? queryClient.getQueryCache().find({ queryKey: homeWorktreeCountsKey(hostId), exact: true })
    : undefined
  const connectedAt = client.getLastConnectedAt() ?? 0
  // Judge freshness by the entry getSnapshot actually serves (catalog first, then Home fallback).
  const servedEntry =
    existing?.state.data !== undefined
      ? existing
      : homeExisting?.state.data !== undefined
        ? homeExisting
        : undefined
  const servedDataAt = servedEntry?.state.dataUpdatedAt ?? 0
  if (servedDataAt === 0 || servedEntry?.state.isInvalidated || servedDataAt < connectedAt) {
    scheduleRefresh()
  }
  // Exec-scoped entries have no QueryObserver; re-seed if TanStack Query GCs them after idle gcTime.
  const unsubscribeCache = !includeHomeFallback
    ? queryClient.getQueryCache().subscribe((event) => {
        if (event.type === 'removed' && event.query.queryHash === catalogHash) {
          scheduleRefresh()
        }
      })
    : undefined
  const unsubscribe = subscribeSharedClientEvents(client, (event) => {
    if (
      event.type === 'worktreesChanged' ||
      event.type === 'reposChanged' ||
      (event.type === 'relayHostRowsChanged' && event.hostId === target.exec) ||
      (event.type === 'ready' && 'replayed' in event)
    ) {
      scheduleRefresh()
    }
  })
  return () => {
    disposed = true
    if (timer !== null) {
      clearTimeout(timer)
    }
    unsubscribeCache?.()
    unsubscribe()
  }
}

/**
 * Normalized root paths cached for the chat's execution host. Never issues worktree.ps for text
 * spans or settled turns; only refreshes the shared delta catalog on workspace/repo changes,
 * event-stream gaps, or an absent/stale cache while no host-list screen actively owns it.
 */
export function useCachedKnownWorkspaceRoots({
  hostId,
  executionHost,
  worktreeHostId,
  client,
  connState,
  enabled
}: {
  hostId?: string
  executionHost?: string
  worktreeHostId?: string | null
  client: RpcClient | null
  connState: ConnectionState
  enabled: boolean
}): ReadonlySet<string> {
  const shown = useRouteShown()
  const parsedExecutionHost = executionHost ? parseExecutionHostId(executionHost)?.id : undefined
  const target = useMemo<HostQueryTarget>(
    () => (parsedExecutionHost ? { exec: parsedExecutionHost } : HOST_LIST_TARGET),
    [parsedExecutionHost]
  )
  const includeHomeFallback = !executionHost
  const hasScope =
    enabled && Boolean(hostId) && (!executionHost || parsedExecutionHost !== undefined)
  const subscribed = shown && hasScope
  const scopedHostId = hostId ?? ''
  const queryClient = useQueryClient()
  const worktrees = useCachedCatalogWorktrees(
    queryClient,
    scopedHostId,
    target,
    includeHomeFallback,
    hasScope,
    subscribed
  )

  useEffect(() => {
    if (!subscribed || !hostId || !client || connState !== 'connected') {
      return
    }
    return subscribeCatalogRootRefresh(queryClient, hostId, target, includeHomeFallback, client)
  }, [subscribed, hostId, target, includeHomeFallback, client, connState, queryClient])

  const rootsKey = useMemo(() => {
    if (!hasScope || !worktrees || worktrees.length === 0) {
      return ''
    }
    const roots = collectKnownWorkspaceRoots(worktrees, worktreeHostId)
    return roots.size > 0 ? [...roots].sort().join('\0') : ''
  }, [hasScope, worktrees, worktreeHostId])

  return useMemo(
    () => (rootsKey ? new Set(rootsKey.split('\0')) : EMPTY_WORKSPACE_ROOTS),
    [rootsKey]
  )
}
