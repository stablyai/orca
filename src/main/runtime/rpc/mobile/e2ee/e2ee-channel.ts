// Keep E2EE framing outside transport-independent plaintext RPC handlers.
import type { WebSocket } from 'ws'
import { PAIRED_E2EE_HANDSHAKE_DEADLINE_MS } from '../../../../../shared/remote-runtime/e2ee/paired-e2ee-handshake-deadline'
import {
  deriveSharedKey,
  encrypt,
  decrypt,
  decryptBytes
} from '../../../../../shared/remote-runtime/e2ee/node/e2ee-crypto'
import {
  DesktopMobileE2EEV2Session,
  type DesktopMobileE2EEV2Context
} from './mobile-e2ee-v2-desktop-session'
import type { DesktopMobileE2EEV2OutboundItem as V2OutboundItem } from './mobile-e2ee-v2-desktop-outbound'
import { handleDesktopMobileE2EEV2Inbound } from './mobile-e2ee-v2-desktop-inbound'
import { decodeMobileE2EEPublicKey } from './mobile-e2ee-auth-validation'
import { MobileE2EEAdmission, type DeviceResolvers } from './mobile-e2ee-admission'
import {
  mobileE2EEReplyMethod,
  resolveMobileE2EEReplyMethod,
  trackMobileE2EEOutboundBudgetClose,
  type MobileE2EEOutboundBudgetClose
} from './mobile-e2ee-outbound-admission'
import { parseRemoteRuntimeJsonText } from '../../../../../shared/remote-runtime/requests/remote-runtime-request-frames'
import type { MobileE2EEOutboundMemoryBudget } from './mobile-e2ee-outbound-memory-budget'
import { MobileE2EEDesktopOutboundOwner } from './mobile-e2ee-desktop-outbound-owner'
import { createLegacyReplySenders } from './mobile-e2ee-legacy-reply-senders'
import { RuntimeClientCapabilities } from '../../callers/runtime-client-capabilities'
import type * as RpcBinary from '../../transports/rpc-binary-sender'
import type { E2EEAuthenticatedDevice } from '../../server/mobile-e2ee-authenticated-device'

const MAX_CONSECUTIVE_DECRYPT_FAILURES = 5

export type E2EEChannelOptions = DeviceResolvers & {
  serverSecretKey: Uint8Array
  onReady: (channel: E2EEChannel, device: E2EEAuthenticatedDevice) => void
  onError: (code: number, reason: string) => void
  transportContext?: DesktopMobileE2EEV2Context
  requireV2?: boolean
  outboundMemoryBudget?: MobileE2EEOutboundMemoryBudget
  /** Pre-completed v2 hello/ready from relay upgrade headers; skips awaiting_hello. */
  initialV2Session?: DesktopMobileE2EEV2Session
}

type E2EEMessageHandler = (
  plaintext: string,
  encryptedReply: (response: string, method?: string) => void,
  encryptedBinaryReply: RpcBinary.RpcBinarySender
) => void

export class E2EEChannel {
  private state: 'awaiting_hello' | 'awaiting_auth' | 'verifying' | 'ready' | 'destroyed' =
    'awaiting_hello'
  private readonly admission: MobileE2EEAdmission
  private sharedKey: Uint8Array | null = null
  private consecutiveFailures = 0
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null
  private readonly ws: WebSocket
  private readonly serverSecretKey: Uint8Array
  private readonly onReady: (channel: E2EEChannel, device: E2EEAuthenticatedDevice) => void
  private readonly onError: (code: number, reason: string) => void
  private readonly transportContext: DesktopMobileE2EEV2Context
  private readonly requireV2: boolean
  private readonly outbound: MobileE2EEDesktopOutboundOwner
  private v2Session: DesktopMobileE2EEV2Session | null = null
  // Install the handler after readiness so its reply closure has encryption state.
  private messageHandler: E2EEMessageHandler | null = null
  private binaryMessageHandler: ((plaintext: Uint8Array<ArrayBufferLike>) => void) | null = null

  deviceToken: string | null = null

  /** The v2 transcript this socket authenticated under; null on legacy framing. */
  get transcriptHashB64(): string | null {
    return this.v2Session?.transcriptHashB64 ?? null
  }
  authenticatedDevice: E2EEAuthenticatedDevice | null = null
  readonly capabilitySource = new RuntimeClientCapabilities()

  constructor(ws: WebSocket, options: E2EEChannelOptions) {
    this.ws = ws
    this.serverSecretKey = options.serverSecretKey
    this.admission = new MobileE2EEAdmission(
      options,
      ws,
      (message) => this.sendEncryptedControl(message),
      options.onError
    )
    this.onReady = options.onReady
    this.onError = options.onError
    this.transportContext = options.transportContext ?? { transport: 'direct' }
    this.requireV2 = options.requireV2 ?? false
    this.outbound = new MobileE2EEDesktopOutboundOwner(
      ws,
      () => Boolean(this.sharedKey),
      (close) => this.closeForOutboundBudget(close),
      this.capabilitySource,
      options.outboundMemoryBudget
    )

    if (options.initialV2Session) {
      this.v2Session = options.initialV2Session
      this.state = 'awaiting_auth'
    }

    this.handshakeTimer = setTimeout(() => {
      this.onError(4002, 'E2EE handshake timeout')
    }, PAIRED_E2EE_HANDSHAKE_DEADLINE_MS)
  }

  onMessage(handler: E2EEMessageHandler): void {
    this.messageHandler = handler
  }

  onBinaryMessage(handler: (plaintext: Uint8Array<ArrayBufferLike>) => void): void {
    this.binaryMessageHandler = handler
  }

  handleRawMessage(raw: string | Uint8Array<ArrayBufferLike>): void {
    if (this.state === 'destroyed' || !this.admission.check()) {
      return
    }
    if (this.state === 'verifying') {
      this.onError(4001, 'Message before authentication')
      return
    }
    if (this.state === 'awaiting_hello') {
      if (typeof raw !== 'string') {
        this.onError(4001, 'Invalid handshake message')
        return
      }
      this.handleHello(raw)
      return
    }
    if (this.v2Session) {
      this.handleV2RawMessage(raw)
      return
    }
    const sharedKey = this.sharedKey
    if (!sharedKey) {
      return
    }

    if (typeof raw !== 'string') {
      const plaintextBytes = decryptBytes(raw, sharedKey)
      if (plaintextBytes === null) {
        this.trackDecryptFailure()
        return
      }
      this.consecutiveFailures = 0
      if (this.state !== 'ready') {
        this.onError(4001, 'Invalid binary message before authentication')
        return
      }
      this.binaryMessageHandler?.(plaintextBytes)
      return
    }

    const plaintext = decrypt(raw, sharedKey)
    if (plaintext === null) {
      this.trackDecryptFailure()
      return
    }

    this.consecutiveFailures = 0
    if (this.state === 'awaiting_auth') {
      this.handleAuth(plaintext)
      return
    }

    const reply = createLegacyReplySenders({
      ws: this.ws,
      outbound: this.outbound,
      request: plaintext,
      getSharedKey: () => this.sharedKey,
      onOversize: (close) => this.closeForOutboundBudget(close)
    })
    this.messageHandler?.(plaintext, reply.text, reply.binary)
  }

  private trackDecryptFailure(): void {
    if (this.state === 'awaiting_auth') {
      // V2 clients pin desktopPublicKeyB64 in e2ee_ready before sending auth, so a post-ready
      // decrypt failure before credential evaluation is a corrupt/stale frame, not an auth rejection.
      if (this.v2Session) {
        this.onError(4003, 'Decryption failed before authentication')
      } else {
        // Legacy e2ee_ready omits the server key; a wrong key cannot recover and invokes auth retry.
        this.onError(4001, 'Unauthorized')
      }
    } else if (++this.consecutiveFailures >= MAX_CONSECUTIVE_DECRYPT_FAILURES) {
      this.onError(4003, 'Too many decryption failures')
    }
  }

  private handleHello(raw: string): void {
    let hello: Record<string, unknown>
    try {
      const parsed = parseRemoteRuntimeJsonText(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return this.onError(4001, 'Invalid handshake message')
      }
      hello = { ...parsed }
    } catch {
      return this.onError(4001, 'Invalid handshake message')
    }

    if (hello.type === 'e2ee_hello' && hello.v === 2) {
      const session = DesktopMobileE2EEV2Session.create({
        hello,
        serverSecretKey: this.serverSecretKey,
        expectedContext: this.transportContext
      })
      if (!session) {
        this.onError(4001, 'Invalid e2ee_hello v2')
        return
      }
      this.v2Session = session
      this.state = 'awaiting_auth'
      if (this.ws.readyState === this.ws.OPEN) {
        this.ws.send(JSON.stringify(session.ready))
      }
      return
    }

    if (this.requireV2) {
      this.onError(4001, 'E2EE v2 required')
      return
    }
    if (hello.type !== 'e2ee_hello' || typeof hello.publicKeyB64 !== 'string') {
      this.onError(4001, 'Invalid e2ee_hello')
      return
    }

    // Derive the same ECDH shared secret on both peers.
    const clientPublicKey = decodeMobileE2EEPublicKey(hello.publicKeyB64)
    if (!clientPublicKey) {
      this.onError(4001, 'Invalid public key')
      return
    }

    this.sharedKey = deriveSharedKey(this.serverSecretKey, clientPublicKey)
    this.state = 'awaiting_auth'

    // Ready must be plaintext so the peer can begin encrypted authentication.
    if (this.ws.readyState === this.ws.OPEN) {
      this.ws.send(JSON.stringify({ type: 'e2ee_ready' }))
    }
  }

  private handleAuth(plaintext: string): void {
    this.state = 'verifying'
    this.admission.authenticate(
      plaintext,
      this.v2Session,
      this.transportContext.transport,
      (device, capabilities) => {
        this.capabilitySource.replace(capabilities)
        this.deviceToken = device.deviceToken ?? null
        this.authenticatedDevice = device
        this.state = 'ready'
        clearTimeout(this.handshakeTimer ?? undefined)
        this.handshakeTimer = null
        this.onReady(this, device)
      }
    )
  }

  private handleV2RawMessage(raw: string | Uint8Array<ArrayBufferLike>): void {
    handleDesktopMobileE2EEV2Inbound({
      session: this.v2Session!,
      raw,
      awaitingAuth: this.state === 'awaiting_auth',
      onDecryptFailure: () => this.trackDecryptFailure(),
      onDecryptSuccess: () => (this.consecutiveFailures = 0),
      onAuth: (plaintext) => this.handleAuth(plaintext),
      onBinary: (plaintext) => this.binaryMessageHandler?.(plaintext),
      onText: (plaintext) => {
        const method = mobileE2EEReplyMethod(plaintext)
        const send = (
          item: V2OutboundItem,
          override?: string,
          opt?: RpcBinary.RpcBinarySendOptions
        ) => this.enqueueV2(item, resolveMobileE2EEReplyMethod(override, method), opt)
        this.messageHandler?.(
          plaintext,
          (res, replyMethod) => send({ kind: 'text', plaintext: res }, replyMethod),
          (res, opt) => send({ kind: 'binary', plaintext: res }, opt?.method, opt)
        )
      },
      onProtocolError: () => this.onError(4001, 'Invalid binary message before authentication')
    })
  }

  private enqueueV2(
    item: V2OutboundItem,
    method: string,
    options?: RpcBinary.RpcBinarySendOptions
  ): RpcBinary.RpcBinarySendResult {
    if (!this.v2Session || this.ws.readyState !== this.ws.OPEN) {
      return false
    }
    return this.outbound.enqueueV2(item, this.v2Session, method, options)
  }

  // Both budget closes kill the remote session: size identifies an oversized producer, queue a backed-up link.
  private closeForOutboundBudget(close: MobileE2EEOutboundBudgetClose): void {
    trackMobileE2EEOutboundBudgetClose(close)
    this.onError(1013, 'Outbound reply buffer overflow')
  }

  private sendEncryptedControl(message: unknown): void {
    if (this.v2Session) {
      this.enqueueV2({ kind: 'text', plaintext: JSON.stringify(message) }, 'control')
    } else if (this.ws.readyState === this.ws.OPEN && this.sharedKey) {
      const frame = encrypt(JSON.stringify(message), this.sharedKey)
      this.outbound.sendLegacyFrame(frame)
    }
  }

  destroy(): void {
    this.state = 'destroyed'
    this.admission.dispose()
    this.capabilitySource.dispose()
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer)
      this.handshakeTimer = null
    }
    this.sharedKey = this.authenticatedDevice = this.v2Session = null
    this.messageHandler = this.binaryMessageHandler = null
    this.outbound.dispose()
  }
}
