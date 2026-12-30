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
  now,
  noteInboundFrame,
  rejectUnavailable,
  assertCurrent
}: {
  socket: WebSocket
  plan: WebRuntimeAuthPlan
  auth: WebRuntimeConnectionAuth
  timers: WebRuntimeConnectionTimers
  owner: WebRuntimeConnectionTransport
  now: () => number
  noteInboundFrame: () => void
  rejectUnavailable: () => void
  assertCurrent?: () => void
}): void {
  const failSocket = (): void => {
    socket.close()
    owner.handleSocketClosed(socket)
  }
  const replacementDeadlineMs = owner.handshakeDeadlineMs
  owner.setState('connecting')
  const connectTimeoutMs =
    replacementDeadlineMs !== null
      ? Math.min(12_000, Math.max(0, replacementDeadlineMs - now()))
      : 12_000
  timers.arm('connect', connectTimeoutMs, () => {
    if (owner.ws === socket && socket.readyState === WebSocket.CONNECTING) {
      failSocket()
    }
  })
  socket.onopen = () => {
    if (owner.ws !== socket) {
      return
    }
    assertCurrent?.()
    timers.clear('connect')
    const effectiveDeadlineMs = replacementDeadlineMs ?? now() + 10_000
    owner.handshakeDeadlineMs = effectiveDeadlineMs
    if (effectiveDeadlineMs - now() <= 0) {
      return failSocket()
    }
    owner.setState('handshaking')
    const handshake = auth.createHandshake(plan)
    owner.handshake = handshake
    try {
      socket.send(handshake.helloText())
    } catch (error) {
      if (error instanceof PairedE2EEDowngradeError && owner.replaceForV2Latch(socket, handshake)) {
        return
      }
      return failSocket()
    }
    const handshakeTimeoutMs = Math.min(10_000, effectiveDeadlineMs - now())
    if (handshakeTimeoutMs <= 0) {
      return failSocket()
    }
    timers.arm('handshake', handshakeTimeoutMs, () => {
      if (owner.ws === socket && (owner.state === 'handshaking' || owner.state === 'migrating')) {
        failSocket()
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
    owner: WebRuntimeConnectionTransport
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
      if (socket) {
        owner.handleSocketClosed(socket)
      }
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
