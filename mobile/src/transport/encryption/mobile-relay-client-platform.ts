import type { RelayClientPlatform } from '../../../../src/shared/remote-runtime/relay/client/relay-client-platform'
import { relayFrontDoorMemory } from '../relay/front-door/relay-front-door-memory'
import { openRelaySocketWithFallback } from '../relay/front-door/relay-front-door-race'
import { inflateMobileCompressedFrame } from './compressed-frame-inflate'
import { latchHostToE2EEV2 } from './e2ee-v2-host-latch'
import { MOBILE_PAIRED_E2EE_PRIMITIVES } from './mobile-paired-e2ee-primitives'
import {
  receiveBinaryAsBase64,
  websocketPayloadToUint8SyncOrAsync
} from './websocket-payload-bytes'

export function createMobileRelayClientPlatform(
  createSocket?: (url: string, headers?: Record<string, string>) => WebSocket
): RelayClientPlatform {
  const openSocket: RelayClientPlatform['createSocket'] = (url, events, headers) => {
    const socket = createSocket
      ? createSocket(url, headers)
      : receiveBinaryAsBase64(createNativeRelayWebSocket(url, headers))
    socket.onopen = events.onOpen
    socket.onmessage = (event) => events.onMessage(event.data)
    socket.onerror = events.onError
    socket.onclose = (event) => events.onClose(event.code, event.reason ?? '')
    return socket
  }
  return {
    primitives: MOBILE_PAIRED_E2EE_PRIMITIVES,
    createSocket: (url, events, headers, credentialKind) =>
      openRelaySocketWithFallback(
        url,
        events,
        headers,
        credentialKind,
        openSocket,
        relayFrontDoorMemory
      ),
    decodeBinary: websocketPayloadToUint8SyncOrAsync,
    inflateFrame: inflateMobileCompressedFrame,
    latchHostToE2EEV2
  }
}

export const MOBILE_RELAY_CLIENT_PLATFORM: RelayClientPlatform = createMobileRelayClientPlatform()

function createNativeRelayWebSocket(url: string, headers?: Record<string, string>): WebSocket {
  if (!headers || typeof navigator === 'undefined' || navigator.product !== 'ReactNative') {
    return new WebSocket(url)
  }
  // React Native's WebSocket constructor accepts a 3rd `{ headers }` option on iOS/Android.
  const socket: unknown = Reflect.construct(WebSocket, [url, undefined, { headers }])
  return socket instanceof WebSocket ? socket : new WebSocket(url)
}
