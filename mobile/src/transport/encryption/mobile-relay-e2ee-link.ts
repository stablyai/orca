import {
  encodeRelayPhoneAuthHeader,
  RELAY_PHONE_AUTH_HEADER,
  RELAY_PHONE_E2EE_HELLO_HEADER,
  RelayPhoneHelloSchema,
  type RelayPhoneHello
} from '../../../../src/shared/remote-runtime/relay/mobile-relay-phone-protocol'
import {
  relayHostCloseReasonFrom,
  type RelayHostCloseReason
} from '../../../../src/shared/remote-runtime/relay/relay-host-close-reason'
import { latchHostToE2EEV2 } from './e2ee-v2-host-latch'
import { MobileE2EEV2ClientSession } from './mobile-e2ee-v2-client-session'
import {
  MobileE2EEV2PhysicalChannel,
  type MobileE2EEV2AuthCredential
} from './mobile-e2ee-v2-physical-channel'
import { encodeBase64Url } from './mobile-session-id-encoding'
import { receiveBinaryAsBase64, websocketPayloadToUint8 } from './websocket-payload-bytes'
import { relayConnectWebSocketUrl } from '../relay/mobile-relay-connect-url'

// Native WebSockets normally emit close immediately after error or a relay-hello
// refusal; bound the missing-close case so recovery is never left pending.
const RELAY_ERROR_CLOSE_GRACE_MS = 250

export class RelayOuterError extends Error {
  // Distinguish hello refusal from close codes; compare free-text close reasons only by exact value.
  constructor(
    readonly code: number,
    readonly rejectedByRelayHello = false,
    readonly closeReason = ''
  ) {
    super(`relay_outer_${code}`)
  }
}

type MobileRelayE2eeLinkOptions = {
  endpoint: { cellUrl: string; relayHostId: string }
  credential: string
  expectedCredentialKind: 'invite' | 'resume'
  deviceToken: string
  authCredential?: MobileE2EEV2AuthCredential
  desktopPublicKeyB64: string
  onReadyAccepted?: () => void
  onAuthenticated: () => void
  onText: (plaintext: string) => void
  onBinary: (plaintext: Uint8Array) => void
  onHello?: (hello: Extract<RelayPhoneHello, { ok: true }>) => void
  // Report close reasons separately because hello refusal and close dispatch order is unspecified, and only close names the cause.
  onHostCloseReason?: (reason: RelayHostCloseReason) => void
  // Fired once relay-auth is on the wire: from here the cell owns the wait.
  onOpen?: () => void
  onError: (error: Error) => void
  createSocket?: (url: string, headers?: Record<string, string>) => WebSocket
}

export class MobileRelayE2eeLink {
  private readonly options: MobileRelayE2eeLinkOptions
  private readonly socket: WebSocket
  private readonly channel: MobileE2EEV2PhysicalChannel
  private outerReady = false
  private closed = false
  private rejectedHelloCode: number | null = null
  private closeGraceTimer: ReturnType<typeof setTimeout> | null = null

  constructor(options: MobileRelayE2eeLinkOptions) {
    this.options = options
    // Why first: a malformed saved desktop key throws here, before any socket exists to leak.
    const session = MobileE2EEV2ClientSession.create({
      desktopPublicKeyB64: options.desktopPublicKeyB64,
      transport: 'relay',
      relayHostId: options.endpoint.relayHostId
    })
    const upgradeHeaders: Record<string, string> = {
      [RELAY_PHONE_AUTH_HEADER]: encodeRelayPhoneAuthHeader(options.credential),
      [RELAY_PHONE_E2EE_HELLO_HEADER]: encodeBase64Url(
        new TextEncoder().encode(JSON.stringify(session.hello))
      )
    }
    const url = relayConnectWebSocketUrl(options.endpoint.cellUrl, options.endpoint.relayHostId)
    this.socket = options.createSocket
      ? options.createSocket(url, upgradeHeaders)
      : receiveBinaryAsBase64(createNativeRelayWebSocket(url, upgradeHeaders))
    // Overlap Curve25519 ECDH with the OS TCP/TLS handshake so acceptReady() only runs HKDF.
    queueMicrotask(() => {
      if (!this.closed) {
        session.precomputeSharedSecret()
      }
    })
    this.channel = new MobileE2EEV2PhysicalChannel({
      session,
      socket: this.socket,
      deviceToken: options.deviceToken,
      authCredential: options.authCredential,
      decodeBinary: websocketPayloadToUint8,
      onReadyAccepted: options.onReadyAccepted,
      onAuthenticated: () => {
        latchHostToE2EEV2(options.desktopPublicKeyB64)
        options.onAuthenticated()
      },
      onText: options.onText,
      onBinary: options.onBinary,
      onError: (error) => this.fail(error)
    })
    this.bindSocket()
  }

  sendText(plaintext: string): boolean {
    return !this.closed && this.channel.sendText(plaintext)
  }

  sendEarlyText(plaintext: string): boolean {
    return !this.closed && this.channel.sendEarlyText(plaintext)
  }

  sendBinary(plaintext: Uint8Array): boolean {
    return !this.closed && this.channel.sendBinary(plaintext)
  }

  getTranscriptHashB64(): string | null {
    return this.channel.getTranscriptHashB64()
  }

  isDeviceKeyAuthenticated(): boolean {
    return this.channel.getAuthKind() === 'device-key'
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.clearCloseGrace()
    this.channel.dispose()
    this.socket.close()
  }

  private bindSocket(): void {
    this.socket.onopen = () => {
      // Always send relay-auth for older relays that ignore Authorization header auth; new relays drop this single redundant frame.
      if (!this.outerReady) {
        try {
          this.socket.send(
            JSON.stringify({
              type: 'relay-auth',
              v: 1,
              mode: 'connect',
              credential: this.options.credential
            })
          )
        } catch (error) {
          this.fail(asError(error))
          return
        }
      }
      this.options.onOpen?.()
    }
    this.socket.onmessage = (event) => {
      if (this.closed || this.rejectedHelloCode !== null) {
        return
      }
      // Once outer relay-hello is accepted synchronously, dispatch straight to channel to avoid a second inbound Promise queue.
      if (this.outerReady) {
        void this.channel.handleMessage(event.data)
        return
      }
      try {
        this.acceptHello(event.data)
      } catch (error) {
        this.fail(asError(error))
      }
    }
    // `error` is often delivered just before `close`; wait for close so a
    // typed relay code is not replaced by a generic transport error.
    this.socket.onerror = () => {
      if (!this.closed) {
        this.awaitClose()
      }
    }
    this.socket.onclose = (event) => {
      this.clearCloseGrace()
      // Ahead of fail(), which no-ops once a missing close already timed out.
      const hostCloseReason = relayHostCloseReasonFrom(event.reason)
      if (hostCloseReason) {
        this.options.onHostCloseReason?.(hostCloseReason)
      }
      this.fail(
        new RelayOuterError(
          this.rejectedHelloCode ?? (event.code || 1006),
          this.rejectedHelloCode !== null,
          event.reason ?? ''
        )
      )
    }
  }

  // Bound waiting for close reason; dead native sockets may never emit it.
  private awaitClose(): void {
    this.closeGraceTimer ??= setTimeout(() => {
      this.closeGraceTimer = null
      this.fail(
        new RelayOuterError(this.rejectedHelloCode ?? 1006, this.rejectedHelloCode !== null)
      )
    }, RELAY_ERROR_CLOSE_GRACE_MS)
  }

  private clearCloseGrace(): void {
    if (this.closeGraceTimer) {
      clearTimeout(this.closeGraceTimer)
      this.closeGraceTimer = null
    }
  }

  private acceptHello(raw: unknown): void {
    if (typeof raw !== 'string') {
      throw new Error('expected plaintext relay hello')
    }
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      throw new Error('invalid relay hello JSON')
    }
    const parsed = RelayPhoneHelloSchema.safeParse(value)
    if (!parsed.success) {
      throw new Error('invalid relay hello')
    }
    if (!parsed.data.ok) {
      // Wait for the following close to preserve the reason needed by recovery.
      this.rejectedHelloCode = parsed.data.code
      this.awaitClose()
      return
    }
    if (parsed.data.credentialKind !== this.options.expectedCredentialKind) {
      throw new Error('relay credential resolved as an unexpected credential kind')
    }
    this.outerReady = true
    this.options.onHello?.(parsed.data)
    // When the relay already forwarded x-orca-e2ee-hello and is streaming e2ee_ready next, avoid a duplicate e2ee_hello.
    if (!parsed.data.e2eeHelloForwarded) {
      this.channel.start()
    }
  }

  private fail(error: Error): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.clearCloseGrace()
    this.channel.dispose()
    this.options.onError(error)
    this.socket.close()
  }
}

function createNativeRelayWebSocket(url: string, headers: Record<string, string>): WebSocket {
  if (typeof navigator === 'undefined' || navigator.product !== 'ReactNative') {
    return new WebSocket(url)
  }
  // React Native's WebSocket constructor accepts a 3rd `{ headers }` option on iOS/Android.
  const socket: unknown = Reflect.construct(WebSocket, [url, undefined, { headers }])
  return socket instanceof WebSocket ? socket : new WebSocket(url)
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
