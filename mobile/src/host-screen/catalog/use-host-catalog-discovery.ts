import { useMemo, useState } from 'react'
import { MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileRelayHost } from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { confirmedChatRows } from '../../worktree/row-presentation/worktree-host-row-identity'
import type { ServerWorkspaces } from '../../worktree/execution-hosts/server-workspaces'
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

export function useConfirmedChatRows(
  { client, lastConnectedAt }: { client: RpcClient | null; lastConnectedAt: number | null },
  query: {
    data?: { worktrees: readonly Worktree[]; hosts?: ServerWorkspaces['hosts'] }
    dataUpdatedAt: number
    isSuccess: boolean
  },
  shown: readonly Worktree[],
  listed?: readonly MobileRelayHost[] | null
) {
  const { data, dataUpdatedAt } = query
  const live = query.isSuccess && lastConnectedAt !== null && dataUpdatedAt >= lastConnectedAt
  return useMemo(() => {
    if (!live || !data || !client || listed === null) {
      return null
    }
    if (!listed || !data.hosts) {
      return confirmedChatRows(shown, data.worktrees)
    }
    const feed = relayHostsFeed(client)
    const byId = new Map(listed.map((host) => [host.hostId, host]))
    const stale = new Set<string>()
    for (const host of data.hosts) {
      const current = byId.get(host.hostId)
      if (
        current?.relay !== 'ready' ||
        !current.sleepAwareEmptyChats ||
        current.installationId !== host.installationId ||
        current.runtimeId !== host.runtimeId ||
        feed.getServerReturns(host.hostId)?.count !== host.rowReturn
      ) {
        stale.add(host.hostId)
      }
    }
    return confirmedChatRows(shown, data.worktrees, stale)
  }, [client, listed, data, live, shown])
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
