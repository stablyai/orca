import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { hashKey, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { hostQueryOptions, useHostQuery } from '../query/host-query'
import { subscribeSharedClientEvents } from '../transport/connection/shared-client-events'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { WorktreeCatalogSnapshot } from '../worktree/catalog/worktree-catalog-snapshot-client'
import { relaysToServers } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import {
  homeWorktreeCountsKey,
  HOST_LIST_POLL_MS,
  HOST_LIST_TARGET,
  hostServerWorkspacesInput,
  hostServerWorkspacesQuery,
  hostWorktreeCatalogKey,
  hostWorktreeCatalogQuery,
  NO_HOST_LIST_INPUT
} from '../host-screen/catalog/host-list-queries'

type WorktreeRow = Pick<
  Worktree,
  'path' | 'repoId' | 'branch' | 'hostId' | 'lastActivityAt' | 'isArchived'
>

const NO_ROWS: readonly WorktreeRow[] = []
// New Workspace only checks existing paths/branches; reuse recent rows instead of re-fetching on open.
export const NEW_WORKSPACE_ROWS_STALE_MS = 60_000

/** Refreshes cached worktree rows only when absent/stale past 60s, on structural events, or after stream gaps. */
function subscribeHostWorktreeRowsRefresh(
  queryClient: QueryClient,
  hostId: string,
  catalogKey: ReturnType<typeof hostWorktreeCatalogKey>,
  client: RpcClient
): () => void {
  const catalogHash = hashKey(catalogKey)
  const homeHash = hashKey(homeWorktreeCountsKey(hostId))
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight = false
  let pendingAfterInFlight = false
  let checkedFreshWhileConnected = false
  let sawNonConnected = client.getState() !== 'connected'
  let refreshedForConnectionAt: number | null = null

  const refresh = (force: boolean): void => {
    if (disposed || client.getState() !== 'connected') {
      return
    }
    const existing = queryClient.getQueryCache().find({ queryKey: catalogKey, exact: true })
    // Active host-list observers already refresh the catalog via host-event-router.
    if (force && existing?.isActive()) {
      return
    }
    if (inFlight) {
      if (force) {
        pendingAfterInFlight = true
      }
      return
    }
    const wasAlreadyFetching = force && existing?.state.fetchStatus === 'fetching'
    inFlight = true
    void queryClient
      .fetchQuery({
        ...hostQueryOptions(
          hostWorktreeCatalogQuery,
          client,
          hostId,
          HOST_LIST_TARGET,
          NO_HOST_LIST_INPUT
        ),
        staleTime: force ? 0 : NEW_WORKSPACE_ROWS_STALE_MS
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
    const lastReadAt =
      existing?.state.fetchStatus === 'fetching'
        ? Date.now()
        : Math.max(existing?.state.dataUpdatedAt ?? 0, existing?.state.errorUpdatedAt ?? 0)
    const waitMs = Math.max(0, lastReadAt + HOST_LIST_POLL_MS - Date.now())
    if (waitMs === 0) {
      refresh(true)
      return
    }
    timer = setTimeout(() => {
      timer = null
      refresh(true)
    }, waitMs)
  }

  const checkFreshness = (): void => {
    if (disposed || checkedFreshWhileConnected || client.getState() !== 'connected') {
      return
    }
    checkedFreshWhileConnected = true
    const existing = queryClient.getQueryCache().find({ queryKey: catalogKey, exact: true })
    const homeExisting = queryClient
      .getQueryCache()
      .find({ queryKey: homeWorktreeCountsKey(hostId), exact: true })
    const hasCatalog = existing?.state.data !== undefined
    const hasHomeCatalog =
      !hasCatalog &&
      queryClient.getQueryData<{ catalog?: WorktreeCatalogSnapshot }>(homeWorktreeCountsKey(hostId))
        ?.catalog !== undefined
    const servedAt = hasCatalog
      ? (existing?.state.dataUpdatedAt ?? 0)
      : hasHomeCatalog
        ? (homeExisting?.state.dataUpdatedAt ?? 0)
        : 0
    const servedInvalidated = hasCatalog
      ? existing?.state.isInvalidated === true
      : hasHomeCatalog
        ? homeExisting?.state.isInvalidated === true
        : false
    if (
      servedAt === 0 ||
      servedInvalidated ||
      Date.now() - servedAt >= NEW_WORKSPACE_ROWS_STALE_MS
    ) {
      refresh(false)
    }
  }

  checkFreshness()

  const stopState = client.onStateChange((state) => {
    if (state === 'connected') {
      if (sawNonConnected) {
        sawNonConnected = false
        checkedFreshWhileConnected = true
        refreshedForConnectionAt = client.getLastConnectedAt()
        scheduleRefresh()
      } else {
        checkFreshness()
      }
    } else {
      sawNonConnected = true
      checkedFreshWhileConnected = false
      refreshedForConnectionAt = null
    }
  })

  // Keep rows populated if TanStack GCs the unobserved catalog or Home fallback entry while the modal stays open.
  const unsubscribeCache = queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type === 'removed' &&
      (event.query.queryHash === catalogHash ||
        (event.query.queryHash === homeHash && queryClient.getQueryData(catalogKey) === undefined))
    ) {
      scheduleRefresh()
    }
  })

  // Keep one subscription across drops so reconnect delivers a replayed ready to catch up missed changes.
  const unsubscribe = subscribeSharedClientEvents(client, (event) => {
    if (event.type === 'worktreesChanged' || event.type === 'reposChanged') {
      scheduleRefresh()
    } else if (event.type === 'ready' && 'replayed' in event) {
      if (
        refreshedForConnectionAt !== null &&
        refreshedForConnectionAt === client.getLastConnectedAt()
      ) {
        refreshedForConnectionAt = null
      } else {
        scheduleRefresh()
      }
    } else if (event.type === 'ready') {
      refreshedForConnectionAt = null
      checkFreshness()
    }
  })

  return () => {
    disposed = true
    if (timer !== null) {
      clearTimeout(timer)
    }
    stopState()
    unsubscribeCache()
    unsubscribe()
  }
}

// Read the shared catalog cache without a QueryObserver that would overwrite hostWorktreeCatalogQuery's signal metadata.
export function useHostWorktreeRows(
  client: RpcClient | null,
  _connected: boolean,
  hostId: string
): readonly WorktreeRow[] {
  const queryClient = useQueryClient()
  const catalogKey = useMemo(() => hostWorktreeCatalogKey(hostId), [hostId])
  const catalogHash = useMemo(() => (hostId ? hashKey(catalogKey) : ''), [hostId, catalogKey])
  const homeHash = useMemo(() => (hostId ? hashKey(homeWorktreeCountsKey(hostId)) : ''), [hostId])

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!catalogHash) {
        return () => {}
      }
      return queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === catalogHash || event.query.queryHash === homeHash) {
          onStoreChange()
        }
      })
    },
    [queryClient, catalogHash, homeHash]
  )

  const getSnapshot = useCallback((): readonly WorktreeRow[] => {
    if (!hostId) {
      return NO_ROWS
    }
    return (
      queryClient.getQueryData<WorktreeCatalogSnapshot>(catalogKey)?.worktrees ??
      queryClient.getQueryData<{ catalog?: WorktreeCatalogSnapshot }>(homeWorktreeCountsKey(hostId))
        ?.catalog?.worktrees ??
      NO_ROWS
    )
  }, [queryClient, hostId, catalogKey])

  const rows = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  useEffect(() => {
    if (!hostId || !client) {
      return
    }
    return subscribeHostWorktreeRowsRefresh(queryClient, hostId, catalogKey, client)
  }, [queryClient, hostId, catalogKey, client])

  return rows
}

// Relayed server workspaces omitted from the desktop's own catalog.
export function useHostServerWorktreeRows(
  client: RpcClient | null,
  connected: boolean,
  hostId: string,
  hostCapabilities: readonly string[]
): readonly WorktreeRow[] {
  const { data } = useHostQuery(
    hostServerWorkspacesQuery,
    { hostId, client },
    HOST_LIST_TARGET,
    hostServerWorkspacesInput(hostCapabilities),
    {
      enabled:
        Boolean(hostId) && connected && client !== null && relaysToServers(client, hostCapabilities)
    }
  )
  return data?.worktrees ?? NO_ROWS
}
