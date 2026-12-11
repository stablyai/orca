import type WebSocket from 'ws'
import { onProxySessionReadinessChanged } from '../../network/proxy-session-readiness-listeners'
import { resolveWebSocketProxy } from '../../network/websocket-proxy-route'
import {
  RoutedWebSocketAgent,
  type WebSocketProxyResolver
} from '../../../shared/network/websocket/routed-websocket-agent'
import { createRelayDataSocket } from '../rpc/transports/relay-transport'
import { createRelayControlSocket } from './control-channel/relay-control-socket-factory'

export type RelayNetworkRoutes = {
  createControlSocket: (url: string, relayJwt: string) => WebSocket
  createDataSocket: (url: string, headers?: Record<string, string>) => WebSocket
}

// Proxy settings or the session's proxy policy changed: proxies skipped after a failure are tried
// again by every relay agent. One listener for the process, holding agents weakly, so routes made
// per broker never pile up listeners or keep a closed broker's agents alive.
const liveAgents = new Set<WeakRef<RoutedWebSocketAgent>>()
onProxySessionReadinessChanged(() => {
  for (const ref of liveAgents) {
    const agent = ref.deref()
    if (agent) {
      agent.forgetFailedProxies()
    } else {
      liveAgents.delete(ref)
    }
  }
})

/**
 * Relay sockets follow the app's proxy (Orca's setting, else the OS proxy), not only the proxy
 * environment: networks that only allow the proxy must still reach the relay. Director calls do the
 * same through mainSessionFetch.
 */
export function createRelayNetworkRoutes(
  resolveProxy: WebSocketProxyResolver = resolveWebSocketProxy
): RelayNetworkRoutes {
  // One agent per scheme for the service's life: each dial resolves its own route, and direct
  // TLS dials resume sessions across reconnects.
  const secure = new RoutedWebSocketAgent({ secure: true, resolveProxy })
  const plain = new RoutedWebSocketAgent({ secure: false, resolveProxy })
  for (const ref of liveAgents) {
    if (!ref.deref()) {
      liveAgents.delete(ref)
    }
  }
  liveAgents.add(new WeakRef(secure))
  liveAgents.add(new WeakRef(plain))
  const agentFor = (url: string): RoutedWebSocketAgent => (url.startsWith('wss:') ? secure : plain)
  return {
    createControlSocket: (url, relayJwt) => createRelayControlSocket(url, relayJwt, agentFor(url)),
    createDataSocket: (url, headers) => createRelayDataSocket(url, headers, agentFor(url))
  }
}
