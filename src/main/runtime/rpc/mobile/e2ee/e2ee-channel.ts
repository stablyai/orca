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
import {
  authenticateMobileE2EE,
  decodeMobileE2EEPublicKey,
  describeMobileE2EEAuthFailure,
  type DeviceKeyResolution,
  type E2EEHandshakeFailureKind
} from './mobile-e2ee-auth-validation'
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

export type E2EEChannelOptions = {
  serverSecretKey: Uint8Array
  resolveAuthenticatedDevice: (token: string) => E2EEAuthenticatedDevice | null
  // Absent: key auth is refused as bad_auth, the same as before device keys existed.
  resolveAuthenticatedDeviceKey?: (deviceId: string) => DeviceKeyResolution<E2EEAuthenticatedDevice>
  onReady: (channel: E2EEChannel, device: E2EEAuthenticatedDevice) => void
  onError: (code: number, reason: string, handshakeFailure?: E2EEHandshakeFailureKind) => void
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
  private state: 'awaiting_hello' | 'awaiting_auth' | 'ready' = 'awaiting_hello'
  private sharedKey: Uint8Array | null = null
  private consecutiveFailures = 0
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null
  private readonly ws: WebSocket
  private readonly serverSecretKey: Uint8Array
  private readonly resolvers: Pick<
    E2EEChannelOptions,
    'resolveAuthenticatedDevice' | 'resolveAuthenticatedDeviceKey'
  >
  private readonly onReady: (channel: E2EEChannel, device: E2EEAuthenticatedDevice) => void
  private readonly onError: E2EEChannelOptions['onError']
  private readonly transportContext: DesktopMobileE2EEV2Context
  private readonly requireV2: boolean
  readonly outbound: MobileE2EEDesktopOutboundOwner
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
    this.resolvers = options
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
      this.onError(4002, 'E2EE handshake timeout', 'timeout')
    }, PAIRED_E2EE_HANDSHAKE_DEADLINE_MS)
  }

  onMessage(handler: E2EEMessageHandler): void {
    this.messageHandler = handler
  }

  onBinaryMessage(handler: (plaintext: Uint8Array<ArrayBufferLike>) => void): void {
    this.binaryMessageHandler = handler
  }

  handleRawMessage(raw: string | Uint8Array<ArrayBufferLike>): void {
    if (this.state === 'awaiting_hello') {
      if (typeof raw !== 'string') {
        this.onError(4001, 'Invalid handshake message', 'handshake_invalid')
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
        this.onError(4001, 'Invalid binary message before authentication', 'handshake_invalid')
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
        this.onError(4003, 'Decryption failed before authentication', 'decrypt')
      } else {
        // Legacy e2ee_ready omits the server key; a wrong key cannot recover and invokes auth retry.
        this.onError(4001, 'Unauthorized', 'decrypt')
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
        return this.onError(4001, 'Invalid handshake message', 'handshake_invalid')
      }
      hello = { ...parsed }
    } catch {
      return this.onError(4001, 'Invalid handshake message', 'handshake_invalid')
    }

    if (hello.type === 'e2ee_hello' && hello.v === 2) {
      const session = DesktopMobileE2EEV2Session.create({
        hello,
        serverSecretKey: this.serverSecretKey,
        expectedContext: this.transportContext
      })
      if (!session) {
        this.onError(4001, 'Invalid e2ee_hello v2', 'handshake_invalid')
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
      this.onError(4001, 'E2EE v2 required', 'handshake_invalid')
      return
    }
    if (hello.type !== 'e2ee_hello' || typeof hello.publicKeyB64 !== 'string') {
      this.onError(4001, 'Invalid e2ee_hello', 'handshake_invalid')
      return
    }

    // Derive the same ECDH shared secret on both peers.
    const clientPublicKey = decodeMobileE2EEPublicKey(hello.publicKeyB64)
    if (!clientPublicKey) {
      this.onError(4001, 'Invalid public key', 'handshake_invalid')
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
    const authentication = authenticateMobileE2EE({
      plaintext,
      v2Session: this.v2Session,
      transport: this.transportContext.transport,
      resolveDevice: this.resolvers.resolveAuthenticatedDevice,
      resolveDeviceKey: this.resolvers.resolveAuthenticatedDeviceKey
    })
    if (!authentication.ok) {
      const failure = describeMobileE2EEAuthFailure(authentication)
      this.sendEncryptedControl(failure.sealedError)
      this.onError(4001, failure.closeReason, failure.handshakeFailure)
      return
    }
    const authenticatedDevice = authentication.device

    this.capabilitySource.replace(authentication.clientCapabilities)
    this.deviceToken = authenticatedDevice.deviceToken ?? null
    this.authenticatedDevice = authenticatedDevice
    this.state = 'ready'
    clearTimeout(this.handshakeTimer ?? undefined)
    this.handshakeTimer = null

    // Complete transport identity checks before auth success; relay resolvers also bind immutable relayDeviceId.
    this.onReady(this, authenticatedDevice)
    this.sendEncryptedControl(
      this.v2Session
        ? { type: 'e2ee_authenticated', v: 2, transcriptHashB64: this.v2Session.transcriptHashB64 }
        : { type: 'e2ee_authenticated' }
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
      onProtocolError: () =>
        this.onError(4001, 'Invalid binary message before authentication', 'handshake_invalid')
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
