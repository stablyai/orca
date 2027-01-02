import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { hashKey, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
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
import { useHostClient } from '../../transport/connection/host-client-hooks'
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
  // Its client goes with it though it reads nothing: without one, this would take the read from a list kept live beside it.
  const { client } = useHostClient(hostId)
  const { data } = useHostQuery(
    hostWorktreeCatalogQuery,
    { hostId, client },
    HOST_LIST_TARGET,
    NO_HOST_LIST_INPUT,
    { enabled: false, subscribed: shown }
  )
  return data?.worktrees
}

/** Observes cached host or Home catalog rows without creating a QueryObserver that overwrites query options. */
function useCachedCatalogWorktrees<Read>(
  queryClient: QueryClient,
  hostId: string,
  target: HostQueryTarget,
  includeHomeFallback: boolean,
  hasScope: boolean,
  subscribed: boolean,
  /** Redraws the reader only when what it returns changes; give it one identity. */
  read: (worktrees: readonly Worktree[] | undefined) => Read
): Read {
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
  const readSnapshot = useCallback(() => read(getSnapshot()), [read, getSnapshot])
  return useSyncExternalStore(subscribe, readSnapshot, readSnapshot)
}

const everyWorktree = (worktrees: readonly Worktree[] | undefined) => worktrees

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

// Lets the tab load first, and tabs passed on the way to another send nothing.
const TAB_AGENT_READ_DELAY_MS = 1000
const TAB_AGENT_LIST_AGE_MS = 30_000

/** The agent of an open tab as its computer lists it. Read again as `asked` turns on, and soon after its tab
 *  shows if the list is old, doesn't have it, or had it snoozed. */
export function useListedTabAgent(tab: {
  hostId: string
  executionHost?: string
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  paneKey: string | undefined
  asked: boolean
}): {
  agent: NonNullable<Worktree['agents']>[number] | undefined
  /** Reads the list as it is now, not a read already out. */
  readAgain: () => Promise<void>
} {
  const { hostId, executionHost, client, connState, worktreeId, paneKey, asked } = tab
  const exec = executionHost ? parseExecutionHostId(executionHost)?.id : undefined
  const target = useMemo<HostQueryTarget>(() => (exec ? { exec } : HOST_LIST_TARGET), [exec])
  const reads = paneKey !== undefined && (!executionHost || exec !== undefined)
  const queryClient = useQueryClient()
  const find = useCallback(
    (worktrees: readonly Worktree[] | undefined) =>
      worktrees
        ?.find((row) => row.worktreeId === worktreeId)
        ?.agents?.find((agent) => agent.paneKey === paneKey),
    [worktreeId, paneKey]
  )
  const agent = useCachedCatalogWorktrees(queryClient, hostId, target, !exec, reads, reads, find)
  const fetchList = useCallback(
    async (staleTime: number, restart = false) => {
      if (client?.getState() !== 'connected') {
        return
      }
      const query = exec ? SERVER_WORKTREE_CATALOG_QUERY : hostWorktreeCatalogQuery
      const options = hostQueryOptions(query, client, hostId, target, NO_HOST_LIST_INPUT)
      if (restart) {
        await queryClient.cancelQueries({ queryKey: options.queryKey, exact: true })
      }
      await queryClient.fetchQuery({ ...options, staleTime }).catch(() => {})
    },
    [client, exec, hostId, queryClient, target]
  )
  // Coming back to the screen counts as showing the tab again.
  const ready = useRouteShown() && reads && connState === 'connected'
  useEffect(() => {
    if (ready && asked) {
      void fetchList(0)
    }
  }, [ready, asked, fetchList])
  const known = agent !== undefined && agent.thread?.state !== 'snoozed'
  useEffect(() => {
    if (!ready) {
      return
    }
    const staleTime = known ? TAB_AGENT_LIST_AGE_MS : 0
    const timer = setTimeout(() => void fetchList(staleTime), TAB_AGENT_READ_DELAY_MS)
    return () => clearTimeout(timer)
  }, [ready, known, paneKey, fetchList])
  const readAgain = useCallback(() => fetchList(0, true), [fetchList])
  return { agent, readAgain }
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
    subscribed,
    everyWorktree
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
