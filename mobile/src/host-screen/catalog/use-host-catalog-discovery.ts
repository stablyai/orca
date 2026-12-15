import { useMemo, useState } from 'react'
import { MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relayHostsFeed, useRelayHosts } from '../../worktree/execution-hosts/relay-hosts-feed'

type InitialQueryActivity = {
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
  catalog: InitialQueryActivity,
  servers: InitialQueryActivity
) {
  const { client, connState, hostId, hostCapabilities, hostStatusPending = false } = args
  const connected = connState === 'connected'
  const announcesHosts = hostCapabilities.includes(
    MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY
  )
  const listedRelayHosts = useRelayHosts(
    subscribed && relays && announcesHosts ? client : null,
    hostCapabilities
  )
  const serversSettledAt = Math.max(servers.dataUpdatedAt, servers.errorUpdatedAt)
  const [relayScope, setRelayScope] = useState(() => ({
    hostId,
    client,
    connected,
    relays,
    baselineSettledAt: serversSettledAt
  }))
  if (
    relayScope.hostId !== hostId ||
    relayScope.client !== client ||
    relayScope.connected !== connected ||
    relayScope.relays !== relays
  ) {
    setRelayScope({ hostId, client, connected, relays, baselineSettledAt: serversSettledAt })
  }
  // Older desktops omit push announcements; read the already-populated feed snapshot on workspace query completion.
  const relayHostsSnapshot: readonly MobileRelayHost[] | null =
    relays && client ? (listedRelayHosts ?? relayHostsFeed(client).getSnapshot()) : null
  const serversSettled =
    servers.isFetchedAfterMount &&
    (relayScope.baselineSettledAt === 0 || serversSettledAt !== relayScope.baselineSettledAt)
  const active = connected && subscribed && !!hostId && client !== null
  const initialCatalogPending =
    active && !catalog.isFetchedAfterMount && (catalog.isFetching || catalog.isPending)
  const serversInitialPending =
    active &&
    relays &&
    !serversSettled &&
    (servers.isFetching || servers.isPending) &&
    (relayHostsSnapshot === null || relayHostsSnapshot.length > 0)
  const relayDiscoveryPending =
    active &&
    (hostStatusPending ||
      serversInitialPending ||
      (relays && refreshing && relayHostsSnapshot === null))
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
