import type { PairedE2EEFraming } from '#shared/remote-runtime/e2ee/paired-e2ee-client-handshake'
import {
  DIRECT_E2EE_HANDSHAKE_DEADLINE_MS,
  PAIRED_E2EE_HANDSHAKE_DEADLINE_MS
} from '#shared/remote-runtime/e2ee/paired-e2ee-handshake-deadline'
import type { PairedE2EEFramingPolicy } from '#shared/remote-runtime/e2ee/paired-e2ee-framing-policy'
import { createDirectSocketFraming, type DirectSocketFraming } from './direct-socket-framing'
import type { PrepareMobileDeviceKeyAuth } from '../encryption/mobile-device-key-auth-contract'
import { isRpcResponse } from '#shared/remote-runtime/rpc/rpc-response-shape'
import { AUTH_REJECTED } from './rpc-client-authentication-retry'
import {
  describeDialFailure,
  isStaleRpcSocketEvent,
  logRpcSocketClose
} from './rpc-socket-close-evidence'
import {
  describeSocketEvent,
  redactSocketEndpoint
} from '../../diagnostics/connection/socket-event-debug'
import {
  getLastBackgroundResumeAt,
  isAppOutsideForeground,
  startForegroundRoundTrip,
  timeSinceBackgroundResumeMs
} from '../connection/socket-deadline-clock'
import { MOBILE_RUNTIME_CLIENT_CAPABILITY_UPDATE_METHOD } from '../connection/mobile-runtime-client-capabilities'
import { LIVENESS_REQUEST_ID_PREFIX } from './rpc-session-liveness-watchdog'
import { RpcSocketDeadlineTimers } from './rpc-socket-deadline-timers'
import { receiveBinaryAsBase64 } from '../encryption/websocket-payload-bytes'
import type { ConnectionLogEmitter } from '../../diagnostics/connection/connection-log-types'
import type { ConnectionState } from '../connection/connection-state'
import type { RpcRequest, RpcResponse } from './rpc-wire-types'

const CONNECT_TIMEOUT_MS = 12_000
const WEBSOCKET_CONNECTING_STATE = 0
const UNAUTHORIZED_CLOSE_CODE = 4001

type SocketSessionOptions = {
  endpoint: string
  deviceToken: string
  serverPublicKeyB64: string
  prepareDeviceKeyAuth?: PrepareMobileDeviceKeyAuth
  shouldPreferBearerToken?: () => boolean
  onDeviceKeyFallbackToToken?: () => void
  framingPolicy: PairedE2EEFramingPolicy
  getCurrentSocket: () => WebSocket | null
  getState: () => ConnectionState
  getReconnectAttempt: () => number
  isIntentionallyClosed: () => boolean
  emitLog: ConnectionLogEmitter
  onHandshakeStarted: () => void
  onAuthenticated: (session: RpcClientSocketSession) => void
  onAuthRejected: (reason: string) => void
  onRpcResponse: (session: RpcClientSocketSession, response: RpcResponse) => void
  onBinary: (bytes: Uint8Array) => void
  onAnyInbound: (receivedAt: number) => void
  onAuthenticatedInbound: (session: RpcClientSocketSession) => void
  onClosed: (session: RpcClientSocketSession, closeCode?: number) => void
  onForcedClose: (session: RpcClientSocketSession) => void
}

export class RpcClientSocketSession {
  readonly socket: WebSocket
  readonly constructedAt = Date.now()
  private readonly resumeAtDial = getLastBackgroundResumeAt()
  /** Set only when the dial failed: a reason sent after opening is the server's text. */
  dialFailure: string | null = null
  private cleanRttMs: number | null = null
  private foregroundRttMs = 0
  private pendingSample: { id: string; read: ReturnType<typeof startForegroundRoundTrip> } | null =
    null
  private opened = false
  private framing: DirectSocketFraming | null = null
  // Why: chosen when the socket opens, so a latch recorded while it was dialing applies.
  private framingKind: PairedE2EEFraming | null = null
  private authenticatedDeviceKeyId: string | null = null
  private readyAccepted = false
  private authenticated = false
  private lastInboundAt: number | null = null
  private readonly deadlines: RpcSocketDeadlineTimers

  constructor(private readonly options: SocketSessionOptions) {
    this.socket = receiveBinaryAsBase64(new WebSocket(options.endpoint))
    this.deadlines = new RpcSocketDeadlineTimers({
      isPending: (kind) =>
        this.options.getCurrentSocket() === this.socket &&
        (kind === 'connect'
          ? this.socket.readyState === WEBSOCKET_CONNECTING_STATE
          : !this.authenticated),
      getReconnectAttempt: this.options.getReconnectAttempt,
      emitLog: this.options.emitLog,
      onExpired: () => this.options.onForcedClose(this)
    })
    this.attachHandlers()
    this.deadlines.arm('connect', CONNECT_TIMEOUT_MS)
  }

  spansBackground(): boolean {
    return isAppOutsideForeground() || this.resumeAtDial !== getLastBackgroundResumeAt()
  }

  resumeDial(minimumMs: number): boolean {
    if (this.socket.readyState > WebSocket.OPEN) {
      return false
    }
    if (this.readyAccepted && !this.authenticated && this.cleanRttMs !== null) {
      const budget = this.getResumeProbeTimeoutMs(minimumMs)
      const sinceResume = timeSinceBackgroundResumeMs()
      // A duplicate nudge cannot restart the budget, and the cap must fit a full exchange.
      if (sinceResume !== null && budget > this.cleanRttMs) {
        return this.deadlines.resume(budget - sinceResume)
      }
    }
    return this.deadlines.resume()
  }

  sendEncrypted(request: RpcRequest): boolean {
    if (this.socket.readyState === WebSocket.OPEN && this.framing) {
      try {
        if (
          this.cleanRttMs === null &&
          (request.method === MOBILE_RUNTIME_CLIENT_CAPABILITY_UPDATE_METHOD ||
            request.id.startsWith(LIVENESS_REQUEST_ID_PREFIX))
        ) {
          this.pendingSample = { id: request.id, read: startForegroundRoundTrip() }
        }
        if (this.framing.sendText(JSON.stringify(request))) {
          return true
        }
      } catch {
        // A close listener can throw after dispatch. Preserve the pending request's unknown delivery.
        if (this.options.getCurrentSocket() !== this.socket) {
          return true
        }
        this.options.onForcedClose(this)
        return false
      }
    }
    console.log('[net] sendEncrypted FAILED — channel not ready', {
      hasWs: this.options.getCurrentSocket() !== null,
      readyState: this.socket.readyState,
      hasKey: this.framing !== null,
      state: this.options.getState()
    })
    if (
      this.options.getState() === 'connected' &&
      this.options.getCurrentSocket() === this.socket &&
      this.socket.readyState !== WebSocket.OPEN
    ) {
      console.log('[net] sendEncrypted detected ws desync — forcing reconnect', {
        readyState: this.socket.readyState
      })
      this.options.onForcedClose(this)
    }
    return false
  }

  getResumeProbeTimeoutMs(minimumMs: number): number {
    // Allow for radio wake and jitter, but cap two silent attempts at 15 seconds.
    return Math.max(minimumMs, Math.min(7_500, 3 * (this.cleanRttMs ?? this.foregroundRttMs)))
  }

  getTranscriptHashB64(): string | null {
    return this.framing?.getTranscriptHashB64?.() ?? null
  }

  isDeviceKeyAuthenticated(): boolean {
    return this.authenticatedDeviceKeyId !== null && this.framing?.getAuthKind?.() === 'device-key'
  }

  getAuthenticatedDeviceKeyId(): string | null {
    return this.isDeviceKeyAuthenticated() ? this.authenticatedDeviceKeyId : null
  }

  close(): void {
    this.socket.close()
  }

  clearTimers(): void {
    this.deadlines.clearAll()
  }

  clearKey(): void {
    this.framing?.dispose()
    this.framing = null
  }

  private attachHandlers(): void {
    this.socket.onopen = () => {
      this.opened = true
      if (this.isStale('open')) {
        return
      }
      // A queued open or ready can beat both the resume nudge and an overdue native timer.
      if (this.spansBackground() && this.deadlines.expired()) {
        this.options.onForcedClose(this)
        return
      }
      console.log('[net] ws.onopen', { attempt: this.options.getReconnectAttempt() })
      this.deadlines.clearConnect()
      this.options.onHandshakeStarted()
      this.options.emitLog('success', 'WebSocket open', 'Starting E2EE handshake')
      this.startHandshake()
    }
    this.socket.onmessage = (event) => {
      if (this.isStale('message')) {
        return
      }
      const receivedAt = Date.now()
      this.lastInboundAt = receivedAt
      this.options.onAnyInbound(receivedAt)
      this.framing?.handleInbound(event.data)
    }
    this.socket.onclose = (event) => {
      const closeCode = logRpcSocketClose({
        event,
        state: this.options.getState(),
        attempt: this.options.getReconnectAttempt(),
        intentionallyClosed: this.options.isIntentionallyClosed(),
        endpoint: redactSocketEndpoint(this.options.endpoint),
        constructedAt: this.constructedAt,
        authenticated: this.authenticated,
        lastInboundAt: this.lastInboundAt
      })
      this.dialFailure = this.opened ? null : describeDialFailure(event)
      this.options.onClosed(this, this.classifyClose(closeCode))
    }
    this.socket.onerror = (event) => {
      if (this.isStale('error')) {
        return
      }
      const error = event as { message?: string } | undefined
      const description = describeSocketEvent(event)
      console.log('[net] ws.onerror', {
        message: error?.message,
        state: this.options.getState(),
        attempt: this.options.getReconnectAttempt(),
        eventKeys: description.keys,
        eventStr: description.json
      })
    }
  }

  // Before v2 ready, old hosts answer 4001 to an unsupported hello; treat it as auth failure only after prior v2 proof.
  private classifyClose(closeCode: number | undefined): number | undefined {
    if (this.framingKind !== 'v2' || this.readyAccepted || closeCode !== UNAUTHORIZED_CLOSE_CODE) {
      return closeCode
    }
    const policy = this.options.framingPolicy
    const countsAsAuthFailure = policy.helloRefusalIsAuthFailure()
    policy.noteV2HelloRefused()
    return countsAsAuthFailure ? closeCode : undefined
  }

  private startHandshake(): void {
    const isCurrent = () => this.options.getCurrentSocket() === this.socket
    const policy = this.options.framingPolicy
    this.framingKind = policy.framingForNextDial()
    const keyAuth = this.options.prepareDeviceKeyAuth?.(
      this.framingKind === 'v2' && !this.options.shouldPreferBearerToken?.()
    )
    if (keyAuth?.credentialNotReady) {
      // Wait for Keychain load instead of sending a migrated sentinel as a bearer token.
      this.options.onForcedClose(this)
      return
    }
    this.authenticatedDeviceKeyId = keyAuth?.deviceKeyId ?? null
    let exchange = startForegroundRoundTrip()
    this.framing = createDirectSocketFraming({
      framing: this.framingKind,
      mayUseLegacy: policy.mayUseLegacy,
      socket: this.socket,
      serverPublicKeyB64: this.options.serverPublicKeyB64,
      deviceToken: this.options.deviceToken,
      authCredential: keyAuth?.authCredential,
      emitLog: this.options.emitLog,
      events: {
        onReadyAccepted: () => {
          // A repeated legacy ready must not keep extending the wait.
          if (!this.readyAccepted) {
            if (this.spansBackground() && this.deadlines.expired()) {
              this.options.onForcedClose(this)
              return
            }
            this.readyAccepted = true
            this.deadlines.clearHandshake()
            this.deadlines.arm(
              'handshake',
              DIRECT_E2EE_HANDSHAKE_DEADLINE_MS - PAIRED_E2EE_HANDSHAKE_DEADLINE_MS
            )
            const hello = exchange()
            this.cleanRttMs = hello.clean ? hello.ms : null
            this.foregroundRttMs = hello.ms
            exchange = startForegroundRoundTrip()
          }
        },
        onAuthenticated: () => {
          const auth = exchange()
          if (auth.clean) {
            this.cleanRttMs = auth.ms
          }
          this.foregroundRttMs = Math.max(this.foregroundRttMs, auth.ms)
          this.deadlines.clearHandshake()
          this.authenticated = true
          // Why: latch only once the host proved its key; an unauthenticated ready is forgeable.
          if (this.framingKind === 'v2') {
            policy.noteV2Authenticated()
          }
          keyAuth?.onAuthenticated()
          this.options.onAuthenticated(this)
        },
        onText: (plaintext) => {
          if (isCurrent()) {
            this.options.onAuthenticatedInbound(this)
            this.deliverRpcText(plaintext)
          }
        },
        onBinary: (plaintext) => {
          if (isCurrent()) {
            this.options.onAuthenticatedInbound(this)
            this.options.onBinary(plaintext)
          }
        },
        onAuthRejected: (error) => {
          if (!isCurrent()) {
            return
          }
          this.deadlines.clearHandshake()
          const disposition = keyAuth?.onAuthRejected(error) ?? 'reject'
          if (disposition === 'fallback-to-token') {
            this.options.onDeviceKeyFallbackToToken?.()
            this.options.onForcedClose(this)
            return
          }
          if (disposition === 'retry') {
            this.options.onForcedClose(this)
            return
          }
          this.options.onAuthRejected(AUTH_REJECTED)
        },
        onProtocolError: (error) => {
          if (isCurrent()) {
            console.log('[net] e2ee protocol error — closing', { message: error.message })
            this.options.onForcedClose(this)
          }
        }
      }
    })
    try {
      this.framing.start()
    } catch {
      this.options.onForcedClose(this)
      return
    }
    this.deadlines.arm('handshake', PAIRED_E2EE_HANDSHAKE_DEADLINE_MS)
  }

  private deliverRpcText(plaintext: string): void {
    let response: unknown
    try {
      response = JSON.parse(plaintext)
    } catch {
      return
    }
    if (isRpcResponse(response)) {
      if (this.pendingSample?.id === response.id) {
        const sample = this.pendingSample.read()
        this.pendingSample = null
        if (sample.clean) {
          this.cleanRttMs = sample.ms
        }
      }
      this.options.onRpcResponse(this, response)
    }
  }

  private isStale(eventName: string): boolean {
    return isStaleRpcSocketEvent(
      this.options.getCurrentSocket(),
      this.socket,
      eventName,
      this.options.getState(),
      this.options.getReconnectAttempt()
    )
  }
}
