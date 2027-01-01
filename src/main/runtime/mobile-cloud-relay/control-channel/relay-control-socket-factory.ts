import type { Agent } from 'node:http'
import type { SecureContext } from 'node:tls'
import type WebSocket from 'ws'
import { createEnvProxiedWebSocket } from '#shared/network/websocket/env-proxy-websocket-agent'
import { RELAY_HOST_CAPABILITY_HEADERS } from './relay-control-protocol'

/** Without an agent the socket honors the proxy environment. */
export function createRelayControlSocket(
  url: string,
  relayJwt: string,
  agent?: Agent,
  secureContext?: SecureContext
): WebSocket {
  return createEnvProxiedWebSocket(url, {
    headers: { authorization: `Bearer ${relayJwt}`, ...RELAY_HOST_CAPABILITY_HEADERS },
    perMessageDeflate: false,
    maxPayload: 64 * 1024,
    ...(agent ? { agent } : {}),
    ...(secureContext ? { secureContext } : {})
  })
}
