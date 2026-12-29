import {
  createPairedE2EEClientHandshake,
  PairedE2EEDowngradeError,
  type PairedE2EEFraming
} from '../../../../src/shared/remote-runtime/e2ee/paired-e2ee-client-handshake'
import { MOBILE_PAIRED_E2EE_PRIMITIVES } from '../encryption/mobile-paired-e2ee-primitives'
import {
  PairedE2EEAuthenticationError,
  PairedE2EEV2PhysicalChannel,
  type PairedE2EEClientCredential
} from '../../../../src/shared/remote-runtime/relay/client/paired-e2ee-v2-physical-channel'
import { inflateMobileCompressedFrame } from '../encryption/compressed-frame-inflate'
import type { ConnectionLogEmitter } from '../../diagnostics/connection/connection-log-types'
import { websocketPayloadToUint8SyncOrAsync } from '../encryption/websocket-payload-bytes'

export type DirectSocketFramingEvents = {
  onReadyAccepted: () => void
  onAuthenticated: () => void
  onText: (plaintext: string) => void
  onBinary: (plaintext: Uint8Array) => void
  onAuthRejected: (error?: PairedE2EEAuthenticationError) => void
  onProtocolError: (error: Error) => void
}

export type DirectSocketFraming = {
  // Throws when the hello cannot be written.
  start: () => void
  handleInbound: (raw: unknown) => void
  // False only if refused before dispatch. A socket error closes the connection.
  sendText: (plaintext: string) => boolean
  // Same contract as sendText, for browser tunnel frames.
  sendBinary: (plaintext: Uint8Array) => boolean
  getTranscriptHashB64?: () => string | null
  getAuthKind?: () => 'token' | 'device-key'
  dispose: () => void
}

export function createDirectSocketFraming(args: {
  framing: PairedE2EEFraming
  mayUseLegacy: () => boolean
  socket: WebSocket
  serverPublicKeyB64: string
  deviceToken: string
  authCredential?: PairedE2EEClientCredential
  emitLog: ConnectionLogEmitter
  events: DirectSocketFramingEvents
}): DirectSocketFraming {
  return args.framing === 'v2' ? createV2Framing(args) : createLegacyFraming(args)
}

function createV2Framing(args: Parameters<typeof createDirectSocketFraming>[0]) {
  const { events } = args
  let readyAccepted = false
  const authCredential: PairedE2EEClientCredential = args.authCredential ?? {
    kind: 'token',
    deviceToken: args.deviceToken
  }
  const channel = new PairedE2EEV2PhysicalChannel({
    handshake: createPairedE2EEClientHandshake({
      primitives: MOBILE_PAIRED_E2EE_PRIMITIVES,
      hostPublicKeyB64: args.serverPublicKeyB64,
      framing: 'v2',
      transport: 'direct'
    }),
    socket: args.socket,
    credential: authCredential,
    decodeBinary: websocketPayloadToUint8SyncOrAsync,
    inflateFrame: inflateMobileCompressedFrame,
    onReadyAccepted: () => {
      readyAccepted = true
      args.emitLog(
        'success',
        'Received e2ee_ready (v2)',
        authCredential.kind === 'device-key' ? 'Sending device key proof' : 'Sending device token'
      )
      events.onReadyAccepted()
    },
    onAuthenticated: events.onAuthenticated,
    onText: events.onText,
    onBinary: events.onBinary,
    // Pre-ready errors (re-keyed host, legacy ready) count against auth retries; post-ready decrypt/framing errors reconnect.
    onError: (error) => {
      if (error instanceof PairedE2EEAuthenticationError) {
        events.onAuthRejected(error)
      } else if (!readyAccepted) {
        events.onAuthRejected()
      } else {
        events.onProtocolError(error)
      }
    }
  })
  return {
    start: () => {
      channel.start()
      args.emitLog('info', 'Sent e2ee_hello (v2)', 'Awaiting server e2ee_ready')
    },
    handleInbound: (raw: unknown) => void channel.handleMessage(raw),
    sendText: (plaintext: string) => channel.sendText(plaintext),
    sendBinary: (plaintext: Uint8Array) => channel.sendBinary(plaintext),
    getTranscriptHashB64: () => channel.getTranscriptHashB64(),
    getAuthKind: () => channel.getAuthKind(),
    dispose: () => channel.dispose()
  }
}

function createLegacyFraming(args: Parameters<typeof createDirectSocketFraming>[0]) {
  const { events, socket } = args
  const handshake = createPairedE2EEClientHandshake({
    primitives: MOBILE_PAIRED_E2EE_PRIMITIVES,
    hostPublicKeyB64: args.serverPublicKeyB64,
    framing: 'legacy',
    legacyGate: { mayUseLegacy: args.mayUseLegacy }
  })
  let keyed = false
  let authenticated = false
  let disposed = false

  const sendText = (plaintext: string): boolean => {
    if (!keyed || disposed) {
      return false
    }
    const frame = handshake.channel.sealText(plaintext)
    try {
      socket.send(frame)
    } catch {
      events.onProtocolError(new Error('Socket write failed'))
    }
    return true
  }

  const sendBinary = (plaintext: Uint8Array): boolean => {
    if (!keyed || disposed || !authenticated) {
      return false
    }
    socket.send(handshake.channel.sealBinary(plaintext))
    return true
  }

  const sendAuth = async (): Promise<void> => {
    try {
      const frame = await handshake.sealAuth({ kind: 'token', deviceToken: args.deviceToken })
      if (disposed) {
        return
      }
      // Why: another socket may have latched this host to v2 while the auth step ran.
      if (!args.mayUseLegacy()) {
        throw new PairedE2EEDowngradeError('auth')
      }
      socket.send(frame)
    } catch (error) {
      if (!disposed) {
        events.onProtocolError(error instanceof Error ? error : new Error(String(error)))
      }
    }
  }

  const handleHandshake = (raw: string): void => {
    const ready = handshake.acceptReadyText(raw)
    if (ready === 'downgrade_refused') {
      events.onProtocolError(new PairedE2EEDowngradeError('auth'))
      return
    }
    if (ready === 'accepted') {
      args.emitLog('success', 'Received e2ee_ready', 'Sending device token')
      events.onReadyAccepted()
      void sendAuth()
      return
    }
    const plaintext = keyed ? handshake.channel.openText(raw) : null
    if (plaintext === null) {
      return
    }
    const reply = handshake.classifyAuthReply(plaintext)
    if (reply.kind === 'authenticated') {
      authenticated = true
      events.onAuthenticated()
    } else if (
      reply.kind === 'rejected' &&
      (reply.type === 'e2ee_error' || reply.errorCode === 'unauthorized')
    ) {
      console.log('[net] e2ee auth FAILED', { msgType: reply.type, code: reply.errorCode })
      events.onAuthRejected()
    }
  }

  const processInbound = (raw: unknown): void | Promise<void> => {
    if (disposed) {
      return
    }
    if (typeof raw === 'string') {
      if (!authenticated) {
        handleHandshake(raw)
        return
      }
      const plaintext = keyed ? handshake.channel.openText(raw) : null
      if (plaintext !== null) {
        events.onText(plaintext)
      }
      return
    }
    if (!authenticated || !keyed) {
      return
    }
    const decoded = websocketPayloadToUint8SyncOrAsync(raw)
    if (decoded === null || decoded instanceof Uint8Array) {
      const plaintext = decoded ? handshake.channel.openBinary(decoded) : null
      if (plaintext) {
        events.onBinary(plaintext)
      }
      return
    }
    return decoded.then((bytes) => {
      if (disposed || !bytes || !keyed) {
        return
      }
      const plaintext = handshake.channel.openBinary(bytes)
      if (plaintext) {
        events.onBinary(plaintext)
      }
    })
  }

  // Keep binary and text frames FIFO when binary decoding is async (Blob) without delaying sync frames.
  let pendingQueue: unknown[] | null = null

  const drainQueue = (pending: Promise<void>): void => {
    void pending
      .catch((error: unknown) => {
        if (!disposed) {
          events.onProtocolError(error instanceof Error ? error : new Error(String(error)))
        }
      })
      .finally(() => {
        if (disposed || !pendingQueue) {
          pendingQueue = null
          return
        }
        while (pendingQueue.length > 0 && !disposed) {
          const next = pendingQueue.shift()
          let nextPending: void | Promise<void>
          try {
            nextPending = processInbound(next)
          } catch (error) {
            pendingQueue = null
            events.onProtocolError(error instanceof Error ? error : new Error(String(error)))
            return
          }
          if (nextPending) {
            drainQueue(nextPending)
            return
          }
        }
        pendingQueue = null
      })
  }

  const handleInbound = (raw: unknown): void => {
    if (disposed) {
      return
    }
    if (pendingQueue) {
      pendingQueue.push(raw)
      return
    }
    const pending = processInbound(raw)
    if (pending) {
      pendingQueue = []
      drainQueue(pending)
    }
  }

  return {
    start: () => {
      socket.send(handshake.helloText())
      args.emitLog('info', 'Sent e2ee_hello', 'Awaiting server e2ee_ready')
      keyed = true
    },
    handleInbound,
    sendText,
    sendBinary,
    dispose: () => {
      disposed = true
      pendingQueue = null
    }
  }
}
