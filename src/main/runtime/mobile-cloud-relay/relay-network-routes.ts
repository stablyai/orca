import type WebSocket from 'ws'
import type { ProxyLookupSession } from '../../network/electron-default-proxy-session'
import {
  createCachedWebSocketRouteResolver,
  lookupWebSocketRoute,
  createRoutedWebSocketAgentSelector
} from '../../network/websocket-proxy-route'
import { getOsTrustSecureContext } from '../../network/node-system-ca'
import { createRelayDataSocket } from '../rpc/transports/relay-transport'
import { createRelayControlSocket } from './control-channel/relay-control-socket-factory'

type RelayNetworkRoutes = {
  createControlSocket: (url: string, relayJwt: string) => WebSocket
  createDataSocket: (url: string, headers?: Record<string, string>) => WebSocket
}

/**
 * Relay sockets follow the app's proxy (Orca's setting, else the OS proxy), not only the proxy
 * environment: networks that only allow the proxy must still reach the relay. Director calls do the
 * same through cloudSessionFetch.
 */
export function createRelayNetworkRoutes(proxySession?: ProxyLookupSession): RelayNetworkRoutes {
  // One agent per scheme for the service's life: each dial resolves its own route, and direct
  // TLS dials resume sessions across reconnects.
  const resolveProxy = proxySession
    ? createCachedWebSocketRouteResolver((target) => lookupWebSocketRoute(target, proxySession))
        .resolve
    : undefined
  const agentFor = createRoutedWebSocketAgentSelector(resolveProxy)
  return {
    createControlSocket: (url, relayJwt) =>
      createRelayControlSocket(url, relayJwt, agentFor(url), getOsTrustSecureContext()),
    createDataSocket: (url, headers) =>
      createRelayDataSocket(url, headers, agentFor(url), getOsTrustSecureContext())
  }
}
