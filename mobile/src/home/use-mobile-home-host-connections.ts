import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  accountsSnapshotKey,
  subscribeAccountsSnapshots
} from '../accounts/accounts-snapshot-stream'
import { subscribeToDesktopNotifications } from '../notifications/mobile-notifications'
import { retainHostConnectionInvalidation } from '../query/host-connection-invalidation'
import { retainHostEventRouter } from '../query/host-event-router'
import { keepNativeHostQueries } from '../query/native-query-persistence'
import { connectivityHandoffs } from '../transport/connection/connectivity-handoff'
import { useRpcClientContext } from '../transport/connection/client-context'
import { usePrimeHosts } from '../transport/connection/host-client-hooks'
import {
  createHomeAutoConnectStallState,
  HOME_AUTO_CONNECT_LIMIT,
  reconcileHomeStallState,
  selectHomeAutoConnectHostIds,
  type HomeAutoConnectClientSnapshot
} from '../transport/hosts/home-host-auto-connect'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { HostCatalogEntry, HostProfile } from '../host-catalog/host-profile'
import { recomputeOn } from '../hooks/recompute-on'
import { useAllHostClients } from '../transport/connection/use-all-host-clients'
import {
  readMobileHomeLastConnected,
  readMobileHomeReconnectAttempts,
  reconcileMobileHomeHostStates
} from './mobile-home-connection-state'

// Home's per-desktop reads (counts, stats) are queries; this wires what a connection carries besides them.
function wireMobileHomeHostSubscriptions(
  entry: { hostId: string; client: RpcClient },
  queryClient: QueryClient
): () => void {
  const { hostId, client } = entry
  keepNativeHostQueries(queryClient, hostId)
  // Reads Home's queries again on each reconnect, and on the desktop's change notices.
  const stopInvalidation = retainHostConnectionInvalidation(queryClient, hostId, client)
  const router = retainHostEventRouter(queryClient, hostId, client)
  let unsubscribeNotifications: (() => void) | null = null
  let unsubscribeAccounts: (() => void) | null = null
  const wireState = (state: ConnectionState): void => {
    if (state === 'connected') {
      unsubscribeNotifications ??= subscribeToDesktopNotifications(client, hostId)
      // One stream per connection: each subscribe makes the desktop check usage, so focus must not resubscribe.
      unsubscribeAccounts ??= subscribeAccountsSnapshots(client, {
        onSnapshot: (snapshot) => queryClient.setQueryData(accountsSnapshotKey(hostId), snapshot),
        onInvalidSnapshot: () => queryClient.setQueryData(accountsSnapshotKey(hostId), null),
        onStreamError: () => {}
      })
      return
    }
    unsubscribeNotifications?.()
    unsubscribeNotifications = null
    unsubscribeAccounts?.()
    unsubscribeAccounts = null
  }
  // The live state: the client may have connected since the render that listed it.
  wireState(client.getState())
  const unsubscribeState = client.onStateChange(wireState)
  return () => {
    unsubscribeState()
    unsubscribeNotifications?.()
    unsubscribeAccounts?.()
    router.release()
    stopInvalidation()
  }
}

/** The loaded profiles learn of a Disconnect only at the next reload. */
function useHostsWithUserDisconnects(hosts: HostProfile[]): HostProfile[] {
  const context = useRpcClientContext()
  const [disconnects, disconnectMissed] = useReducer((count: number) => count + 1, 0)
  const effectiveHosts = useMemo(
    () =>
      recomputeOn([disconnects], () => {
        const isMissing = (host: HostProfile): boolean =>
          !host.userDisconnected && context.isUserDisconnected(host.id)
        return hosts.some(isMissing)
          ? hosts.map((host) => (isMissing(host) ? { ...host, userDisconnected: true } : host))
          : hosts
      }),
    [context, disconnects, hosts]
  )
  useEffect(() => {
    const wanted = effectiveHosts.filter((host) => !host.userDisconnected)
    const stops = wanted.map(({ id }) => {
      // A Connect must not count: shrinking Home's auto-connect set would close another live computer.
      const check = (): void => {
        if (context.isUserDisconnected(id)) {
          disconnectMissed()
        }
      }
      const stop = context.subscribeHostState(id, check)
      // One may have landed between the render and this subscription.
      check()
      return stop
    })
    return () => stops.forEach((stop) => stop())
  }, [context, effectiveHosts])
  return effectiveHosts
}

export function useMobileHomeHostConnections(
  hosts: HostProfile[],
  hostCatalog: HostCatalogEntry[]
) {
  const queryClient = useQueryClient()
  const [hostStates, setHostStates] = useState<Record<string, ConnectionState>>({})
  const [hostAttempts, setHostAttempts] = useState<Record<string, number>>({})
  const [hostLastConnected, setHostLastConnected] = useState<Record<string, number | null>>({})
  const [stallState, setStallState] = useState(createHomeAutoConnectStallState)
  const hostIds = useMemo(() => hosts.map((host) => host.id), [hosts])
  const effectiveHosts = useHostsWithUserDisconnects(hosts)
  // Keep identity stable when stall changes do not alter the admitted auto-connect set.
  const autoConnectHostKey = useMemo(
    () =>
      selectHomeAutoConnectHostIds(
        effectiveHosts,
        HOME_AUTO_CONNECT_LIMIT,
        stallState.stalledHostIds
      )
        .sort()
        .join('\n'),
    [effectiveHosts, stallState.stalledHostIds]
  )
  const autoConnectHostIds = useMemo(
    () => (autoConnectHostKey ? autoConnectHostKey.split('\n') : []),
    [autoConnectHostKey]
  )
  const primeHosts = usePrimeHosts()
  // Prime before useAllHostClients acquires so openHostClientEntry hits primedHosts instead of re-running loadHosts.
  useEffect(() => {
    if (hosts.length > 0) {
      primeHosts(hosts)
    }
  }, [hosts, primeHosts])

  const allClients = useAllHostClients(hostIds, {
    autoConnectHostIds,
    closeUnusedOnRelease: true
  })
  const subscriptionsRef = useRef(new Map<string, { client: RpcClient; cleanup: () => void }>())

  // Reconcile during render: allClients rebuilds per host tick, and an effect would commit Home twice.
  const [reconciledFrom, setReconciledFrom] = useState<{
    allClients: typeof allClients
    hostCatalog: HostCatalogEntry[]
    hosts: HostProfile[]
  } | null>(null)
  if (
    reconciledFrom?.allClients !== allClients ||
    reconciledFrom.hostCatalog !== hostCatalog ||
    reconciledFrom.hosts !== effectiveHosts
  ) {
    setReconciledFrom({ allClients, hostCatalog, hosts: effectiveHosts })
    const snapshots: HomeAutoConnectClientSnapshot[] = allClients.map((entry) => ({
      hostId: entry.hostId,
      state: entry.state,
      pairingRejected: entry.pairingRejected,
      relayHostReachability: entry.relayHostReachability,
      reconnectAttempts: entry.client.getReconnectAttempt(),
      lastConnectedAt: entry.client.getLastConnectedAt()
    }))
    const deviceConnected = connectivityHandoffs.isConnected()
    setHostAttempts((previous) => readMobileHomeReconnectAttempts(previous, allClients))
    setHostLastConnected((previous) => readMobileHomeLastConnected(previous, allClients))
    setHostStates((previous) => reconcileMobileHomeHostStates(previous, allClients, hostCatalog))
    setStallState((previous) =>
      reconcileHomeStallState(
        previous,
        snapshots,
        effectiveHosts,
        HOME_AUTO_CONNECT_LIMIT,
        deviceConnected
      )
    )
  }

  useEffect(() => {
    const clientsByHostId = new Map(allClients.map((entry) => [entry.hostId, entry.client]))
    for (const [hostId, subscription] of subscriptionsRef.current) {
      if (clientsByHostId.get(hostId) !== subscription.client) {
        subscription.cleanup()
        subscriptionsRef.current.delete(hostId)
      }
    }
    for (const entry of allClients) {
      if (!subscriptionsRef.current.has(entry.hostId)) {
        subscriptionsRef.current.set(entry.hostId, {
          client: entry.client,
          cleanup: wireMobileHomeHostSubscriptions(entry, queryClient)
        })
      }
    }
  }, [allClients, queryClient])

  useEffect(() => {
    const subscriptions = subscriptionsRef.current
    return () => {
      for (const subscription of subscriptions.values()) {
        subscription.cleanup()
      }
      subscriptions.clear()
    }
  }, [])

  return {
    allClients,
    autoConnectHostIds,
    hostAttempts,
    hostLastConnected,
    hostStates
  }
}
