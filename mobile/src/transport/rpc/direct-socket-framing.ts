import { authRejectionError } from '../../../../src/shared/remote-runtime/e2ee/paired-e2ee-auth-reply'
import {
  createPairedE2EEClientHandshake,
  PairedE2EEDowngradeError,
  type PairedE2EEFraming
} from '../../../../src/shared/remote-runtime/e2ee/paired-e2ee-client-handshake'
import { mobileEnterpriseAccess } from '../encryption/mobile-enterprise-access'
import { MOBILE_PAIRED_E2EE_PRIMITIVES } from '../encryption/mobile-paired-e2ee-primitives'
import {
  PairedE2EEAuthenticationError,
  PairedE2EEV2PhysicalChannel,
  type PairedE2EEClientCredential
} from '../../../../src/shared/remote-runtime/relay/client/paired-e2ee-v2-physical-channel'
import { inflateMobileCompressedFrame } from '../encryption/compressed-frame-inflate'
import type { ConnectionLogEmitter } from '../../diagnostics/connection/connection-log-types'
import {
  websocketPayloadToUint8,
  websocketPayloadToUint8SyncOrAsync
} from '../encryption/websocket-payload-bytes'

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
  // false = not ready yet; throws when the socket write fails.
  sendText: (plaintext: string) => boolean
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
  const authCredential: PairedE2EEClientCredential = args.authCredential ?? {
    kind: 'token',
    deviceToken: args.deviceToken
  }
  const handshake = createPairedE2EEClientHandshake({
    primitives: MOBILE_PAIRED_E2EE_PRIMITIVES,
    hostPublicKeyB64: args.serverPublicKeyB64,
    framing: 'v2',
    transport: 'direct'
  })
  const channel = new PairedE2EEV2PhysicalChannel({
    handshake,
    socket: args.socket,
    credential: authCredential,
    mobileAccess: mobileEnterpriseAccess,
    decodeBinary: websocketPayloadToUint8SyncOrAsync,
    inflateFrame: inflateMobileCompressedFrame,
    onReadyAccepted: () => {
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
      } else if (!handshake.transcriptHashB64()) {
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
    getTranscriptHashB64: () => channel.getTranscriptHashB64(),
    getAuthKind: () => channel.getAuthKind(),
    dispose: () => channel.dispose()
  }
}

function createLegacyFraming(args: Parameters<typeof createDirectSocketFraming>[0]) {
  const { events, socket } = args
  const mayUseLegacy = () => !mobileEnterpriseAccess.requiresProof() && args.mayUseLegacy()
  const handshake = createPairedE2EEClientHandshake({
    primitives: MOBILE_PAIRED_E2EE_PRIMITIVES,
    hostPublicKeyB64: args.serverPublicKeyB64,
    framing: 'legacy',
    legacyGate: { mayUseLegacy }
  })
  let keyed = false
  let authenticated = false
  let disposed = false

  const sendText = (plaintext: string): boolean => {
    if (!keyed || disposed) {
      return false
    }
    socket.send(handshake.channel.sealText(plaintext))
    return true
  }

  const sendAuth = async (): Promise<void> => {
    try {
      const frame = await handshake.sealAuth({ kind: 'token', deviceToken: args.deviceToken })
      if (disposed) {
        return
      }
      // Why: another socket may have latched this host to v2 while the auth step ran.
      if (!mayUseLegacy()) {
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
      if (!mayUseLegacy()) {
        events.onProtocolError(new PairedE2EEDowngradeError('auth'))
        return
      }
      authenticated = true
      events.onAuthenticated()
    } else if (
      reply.kind === 'rejected' &&
      (reply.type === 'e2ee_error' || reply.errorCode === 'unauthorized')
    ) {
      const error = authRejectionError(reply, mobileEnterpriseAccess, false)
      if (!(error instanceof PairedE2EEAuthenticationError)) {
        events.onProtocolError(error)
        return
      }
      console.log('[net] e2ee auth FAILED', { msgType: reply.type, code: reply.errorCode })
      events.onAuthRejected()
    }
  }

  const handleInbound = async (raw: unknown): Promise<void> => {
    if (typeof raw === 'string') {
      if (!authenticated) {
        handleHandshake(raw)
        return
      }
      const plaintext = keyed && !disposed ? handshake.channel.openText(raw) : null
      if (plaintext !== null) {
        events.onText(plaintext)
      }
      return
    }
    if (!authenticated) {
      return
    }
    const bytes = await websocketPayloadToUint8(raw)
    if (disposed || !bytes || !keyed) {
      return
    }
    const plaintext = handshake.channel.openBinary(bytes)
    if (plaintext) {
      events.onBinary(plaintext)
    }
  }

  return {
    start: () => {
      socket.send(handshake.helloText())
      args.emitLog('info', 'Sent e2ee_hello', 'Awaiting server e2ee_ready')
      keyed = true
    },
    handleInbound: (raw: unknown) => void handleInbound(raw),
    sendText,
    dispose: () => {
      disposed = true
    }
  }
}
