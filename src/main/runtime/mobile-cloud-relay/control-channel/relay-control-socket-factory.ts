import type WebSocket from 'ws'
import { createEnvProxiedWebSocket } from '../../../../shared/network/websocket/env-proxy-websocket-agent'
import { RELAY_HOST_CAPABILITY_HEADERS } from './relay-control-protocol'

export function createRelayControlSocket(url: string, relayJwt: string): WebSocket {
  return createEnvProxiedWebSocket(url, {
    headers: { authorization: `Bearer ${relayJwt}`, ...RELAY_HOST_CAPABILITY_HEADERS },
    perMessageDeflate: false,
    maxPayload: 64 * 1024
  })
}
