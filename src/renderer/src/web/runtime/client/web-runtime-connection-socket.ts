import type { WebRuntimeConnectionTransport } from './web-runtime-connection-transport'
import type {
  WebRuntimeConnectionLifecycle,
  WebRuntimeConnectionAuth
} from './web-runtime-connection-auth'
import type { PairedRuntimeConnection } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  PairedE2EEDowngradeError,
  type PairedE2EEClientHandshake
} from '../../../../../shared/remote-runtime/e2ee/paired-e2ee-client-handshake'
import type { WebRuntimeAuthPlan } from '../security/web-runtime-credential-source'
import type { WebRuntimeConnectionTimers } from './web-runtime-connection-timers'
import { pairedRuntimeConnectionToken } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'

export function installWebRuntimeSocket({
  socket,
  plan,
  auth,
  timers,
  owner,
  noteInboundFrame,
  rejectUnavailable,
  assertCurrent
}: {
  socket: WebSocket
  plan: WebRuntimeAuthPlan
  auth: WebRuntimeConnectionAuth
  timers: WebRuntimeConnectionTimers
  owner: Pick<
    WebRuntimeConnectionTransport,
    | 'ws'
    | 'state'
    | 'handshake'
    | 'setState'
    | 'handleSocketClosed'
    | 'handleSocketMessage'
    | 'replaceForV2Latch'
  >
  noteInboundFrame: () => void
  rejectUnavailable: () => void
  assertCurrent?: () => void
}): void {
  owner.setState('connecting')
  timers.arm('connect', 12_000, () => {
    if (owner.ws === socket && socket.readyState === WebSocket.CONNECTING) {
      socket.close()
      owner.handleSocketClosed(socket)
    }
  })
  socket.onopen = () => {
    if (owner.ws !== socket) {
      return
    }
    assertCurrent?.()
    timers.clear('connect')
    owner.setState('handshaking')
    const handshake = auth.createHandshake(plan)
    owner.handshake = handshake
    try {
      socket.send(handshake.helloText())
    } catch (error) {
      if (error instanceof PairedE2EEDowngradeError && owner.replaceForV2Latch(socket, handshake)) {
        return
      }
      socket.close()
      owner.handleSocketClosed(socket)
      return
    }
    timers.arm('handshake', 10_000, () => {
      if (owner.ws === socket && (owner.state === 'handshaking' || owner.state === 'migrating')) {
        socket.close()
        owner.handleSocketClosed(socket)
      }
    })
  }
  socket.onmessage = (event) => {
    if (owner.ws !== socket) {
      return
    }
    noteInboundFrame()
    void owner.handleSocketMessage(event.data, socket)
  }
  socket.onclose = (event?: CloseEvent) => owner.handleSocketClosed(socket, event?.code)
  socket.onerror = () => {
    if (owner.ws === socket && owner.state === 'connecting') {
      rejectUnavailable()
    }
  }
}

export function sendWebRuntimeSocketAuth(
  handshake: PairedE2EEClientHandshake,
  {
    owner,
    connection,
    authOwner,
    lifecycle
  }: {
    owner: Pick<WebRuntimeConnectionTransport, 'ws' | 'handshake' | 'state' | 'replaceForV2Latch'>
    connection: PairedRuntimeConnection
    authOwner: WebRuntimeConnectionAuth
    lifecycle: WebRuntimeConnectionLifecycle
  }
): void {
  const socket = owner.ws
  void authOwner.sendAuth({
    handshake,
    fallbackToken: pairedRuntimeConnectionToken(connection),
    // Why: the socket may have closed or been replaced while the auth step ran.
    isCurrent: () =>
      owner.handshake === handshake &&
      owner.ws === socket &&
      socket?.readyState === WebSocket.OPEN &&
      owner.state === 'handshaking',
    send: (frame) => {
      lifecycle.assertCurrent?.()
      socket?.send(frame)
    },
    fail: (error) => {
      if (
        socket &&
        error instanceof PairedE2EEDowngradeError &&
        owner.replaceForV2Latch(socket, handshake)
      ) {
        return
      }
      socket?.close()
    }
  })
}

export function closeWebRuntimeSocket(
  owner: Pick<WebRuntimeConnectionTransport, 'ws' | 'handshake' | 'setState'>
): void {
  owner.ws?.close()
  owner.ws = null
  owner.handshake = null
  owner.setState('disconnected')
}
