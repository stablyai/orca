import { useMemo, useState } from 'react'
import { MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { confirmedChatRows } from '../../worktree/row-presentation/worktree-host-row-identity'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relayHostsFeed, useRelayHosts } from '../../worktree/execution-hosts/relay-hosts-feed'

type QueryActivity = {
  isFetchedAfterMount: boolean
  isFetching: boolean
  isPending: boolean
  dataUpdatedAt: number
  errorUpdatedAt: number
}

// A newer read can finish while the new-workspace sheet still holds the previous rows.
export function useAppliedChatRows(
  { hostId, client }: { hostId: string; client: RpcClient | null },
  query: { data?: { worktrees: readonly Worktree[] }; dataUpdatedAt: number; isSuccess: boolean },
  shown: readonly Worktree[],
  deferred = false
) {
  const [applied, setApplied] = useState<{ session: string; data: unknown } | null>(null)
  const connectedAt = client?.getLastConnectedAt() ?? null
  const session = `${hostId}:${connectedAt}`
  const { data, dataUpdatedAt } = query
  if (deferred && applied && applied.data !== data) {
    setApplied(null)
  }
  const rows = useMemo(() => {
    if (!query.isSuccess || !data || applied?.session !== session) {
      return null
    }
    return applied.data === data ? shown : confirmedChatRows(shown, data.worktrees)
  }, [query.isSuccess, data, applied, session, shown])
  function confirm() {
    if (connectedAt === null || dataUpdatedAt < connectedAt) {
      setApplied(null)
    } else if (applied?.session !== session || applied.data !== data) {
      setApplied({ session, data })
    }
  }
  return { rows, confirm }
}

/** Subscribes to announced relay hosts and derives initial catalog and relay discovery state without waiting on disabled queries. */
export function useHostCatalogDiscovery(
  args: {
    client: RpcClient | null
    connState: ConnectionState
    hostId: string | undefined
    hostCapabilities: readonly string[]
    hostStatusPending?: boolean
  },
  subscribed: boolean,
  relays: boolean,
  refreshing: boolean,
  catalog: QueryActivity,
  servers: QueryActivity
) {
  const { client, connState, hostId, hostCapabilities, hostStatusPending = false } = args
  const connected = connState === 'connected'
  const announces = hostCapabilities.includes(MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY)
  const listed = useRelayHosts(subscribed && relays && announces ? client : null, hostCapabilities)
  const settledAt = Math.max(servers.dataUpdatedAt, servers.errorUpdatedAt)
  const [scope, setScope] = useState(() => ({ hostId, client, connected, relays, settledAt }))
  if (
    scope.hostId !== hostId ||
    scope.client !== client ||
    scope.connected !== connected ||
    scope.relays !== relays
  ) {
    setScope({ hostId, client, connected, relays, settledAt })
  }
  // Older desktops omit push announcements; read the already-populated feed snapshot on workspace query completion.
  const relayHostsSnapshot: readonly MobileRelayHost[] | null =
    relays && client ? (listed ?? relayHostsFeed(client).getSnapshot()) : null
  const serversSettled =
    servers.isFetchedAfterMount && (scope.settledAt === 0 || settledAt !== scope.settledAt)
  const active = connected && subscribed && !!hostId && client !== null
  const initialCatalogPending =
    active && !catalog.isFetchedAfterMount && (catalog.isFetching || catalog.isPending)
  const serversPending =
    active &&
    relays &&
    !serversSettled &&
    // A quick remount can reuse fresh workspace rows without having confirmed the relay list.
    (relayHostsSnapshot === null ||
      (relayHostsSnapshot.length > 0 && (servers.isFetching || servers.isPending)))
  const relayDiscoveryPending =
    active &&
    (hostStatusPending || serversPending || (relays && refreshing && relayHostsSnapshot === null))
  const relayDiscoveryFailed =
    active && relays && !relayDiscoveryPending && relayHostsSnapshot === null && serversSettled

  return useMemo(
    () => ({
      initialCatalogPending,
      relayDiscoveryPending,
      relayDiscoveryFailed,
      relayHostsSnapshot
    }),
    [initialCatalogPending, relayDiscoveryPending, relayDiscoveryFailed, relayHostsSnapshot]
  )
}
