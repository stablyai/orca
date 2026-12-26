import { useMemo, useState } from 'react'
import { MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relayHostsFeed, useRelayHosts } from '../../worktree/execution-hosts/relay-hosts-feed'

type QueryActivity = {
  isFetchedAfterMount: boolean
  isFetching: boolean
  isPending: boolean
  dataUpdatedAt: number
  errorUpdatedAt: number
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
  const allListed = useRelayHosts(
    subscribed && relays && announces ? client : null,
    hostCapabilities,
    'all'
  )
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
  const allRelayHostsSnapshot: readonly MobileRelayHost[] | null =
    relays && client ? (allListed ?? relayHostsFeed(client).getAllSnapshot()) : null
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
      relayHostsSnapshot,
      allRelayHostsSnapshot
    }),
    [
      initialCatalogPending,
      relayDiscoveryPending,
      relayDiscoveryFailed,
      relayHostsSnapshot,
      allRelayHostsSnapshot
    ]
  )
}
