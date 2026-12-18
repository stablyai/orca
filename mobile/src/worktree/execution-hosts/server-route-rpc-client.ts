import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from './execution-host-scoped-rpc-client'
import { relayHostsFeed } from './relay-hosts-feed'

const routeViews = new WeakMap<RpcClient, Map<ExecutionHostId, RpcClient>>()

// Treat a server awaiting status as connecting; an unlisted or incompatible server is unreachable.
function serverConnState(host: MobileRelayHost | undefined): ConnectionState {
  if (host?.relay === 'ready') {
    return 'connected'
  }
  if (
    host?.relay === 'unavailable' &&
    (host.health === 'connecting' || host.health === 'available')
  ) {
    return 'connecting'
  }
  return 'disconnected'
}

/** The paired computer's state while it is down or no server list was ever read, else the server's own. */
export function relayedServerState(
  pairedState: ConnectionState,
  hosts: readonly MobileRelayHost[] | null,
  hostId: ExecutionHostId
): ConnectionState {
  if (pairedState !== 'connected' || !hosts) {
    return pairedState
  }
  return serverConnState(hosts.find((host) => host.hostId === hostId))
}

/** A workspace route's client for a relayed server: calls go there, and so does its connection state. */
export function serverRouteRpcClient(client: RpcClient, hostId: ExecutionHostId): RpcClient {
  let views = routeViews.get(client)
  if (!views) {
    views = new Map()
    routeViews.set(client, views)
  }
  const existing = views.get(hostId)
  if (existing) {
    return existing
  }
  const feed = () => relayHostsFeed(client)
  // The last list stands until the next one, so a server seen down stays down across a paired reconnect.
  const getState = () => relayedServerState(client.getState(), feed().getLastReadSnapshot(), hostId)
  // A server that returns is a new connection, though the paired computer's never dropped.
  const getGeneration = () =>
    (client.getGeneration?.() ?? 0) + (feed().getServerReturns(hostId)?.count ?? 0)
  const getLastConnectedAt = () => {
    const paired = client.getLastConnectedAt()
    return paired === null ? null : Math.max(paired, feed().getServerReturns(hostId)?.at ?? 0)
  }
  const view: RpcClient = {
    ...scopeRpcClientToExecutionHost(client, hostId),
    requestRoute: () => ({ client: view, intermediary: client }),
    getState,
    getGeneration,
    getLastConnectedAt,
    onStateChange: (listener) => {
      const snapshot = () => {
        const state = getState()
        return {
          state,
          key: `${state} ${getGeneration()} ${getLastConnectedAt()} ${client.getReconnectAttempt()}`
        }
      }
      let lastKey = snapshot().key
      const notify = () => {
        const next = snapshot()
        if (next.key !== lastKey) {
          lastKey = next.key
          listener(next.state)
        }
      }
      const stopServer = feed().observe(notify)
      const stopPaired = client.onStateChange(notify)
      return () => {
        stopServer()
        stopPaired()
      }
    }
  }
  views.set(hostId, view)
  return view
}
