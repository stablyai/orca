import { isTailscaleEndpoint } from '../../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import type { ConnectOptions } from './direct-rpc-connect'
import type { RpcClient } from './rpc-client-contract'
import { DirectConnectionLog } from '../../diagnostics/connection/direct-connection-log'
import { AUTH_REJECTED, RpcClientAuthenticationRetry } from './rpc-client-authentication-retry'
import { RpcClientConnectionState } from './rpc-client-connection-state'
import { RpcClientReconnectSchedule } from './rpc-client-reconnect-schedule'
import { buildDirectRpcWireRequest, type RpcRequestFrame } from './rpc-envelope-fields'
import { RpcClientRequestTracker } from './rpc-client-request-tracker'
import { RpcClientSocketCloseController } from './rpc-client-socket-close-controller'
import { RpcClientSocketFactory } from './rpc-client-socket-factory'
import type { RpcClientSocketSession } from './rpc-client-socket-session'
import { RpcClientStreamRegistry } from './rpc-client-stream-registry'
import {
  livenessProbeFrame,
  LIVENESS_REQUEST_ID_PREFIX,
  RpcSessionLivenessWatchdog
} from './rpc-session-liveness-watchdog'
import { isAppInBackground } from '../connection/socket-deadline-clock'
import { isStaleForegroundDial, probeForegroundDirectSession } from './rpc-stale-dial'
import type { ConnectionState, ForegroundNudgeReason } from '../connection/connection-state'
import type { RpcResponse } from './rpc-wire-types'
import { negotiateMobileRuntimeCapabilities } from '../connection/mobile-runtime-capability-negotiation'

const DIRECT_FOREGROUND_PROBE_MIN_INTERVAL_MS = 10_000
export class DirectRpcClient implements RpcClient {
  private socketSession: RpcClientSocketSession | null = null
  private readonly connectionState: RpcClientConnectionState
  private readonly reconnect: RpcClientReconnectSchedule
  private readonly requests: RpcClientRequestTracker
  private readonly streams: RpcClientStreamRegistry
  private readonly liveness: RpcSessionLivenessWatchdog
  private readonly socketFactory: RpcClientSocketFactory
  private readonly authenticationRetry: RpcClientAuthenticationRetry
  private readonly socketClose: RpcClientSocketCloseController
  private requestCounter = 0
  private readonly connectionLog: DirectConnectionLog
  private intentionallyClosed = false
  private authenticationGeneration = 0
  private livenessSession: RpcClientSocketSession | null = null

  constructor(
    private endpoint: string,
    private readonly deviceToken: string,
    serverPublicKeyB64: string,
    private readonly options: ConnectOptions
  ) {
    const getEndpoint = this.getDirectEndpoint
    this.connectionLog = new DirectConnectionLog(getEndpoint, options.onLog)
    this.reconnect = new RpcClientReconnectSchedule({
      get tailnetEndpoint() {
        return isTailscaleEndpoint(getEndpoint())
      },
      previouslyConnected: options.previouslyConnected,
      openConnection: () => this.openConnection(),
      rejectConnectWaiters: (reason) => this.connectionState.rejectWaiters(reason),
      emitLog: (message, detail) =>
        this.connectionLog.emit('info', message, detail, { code: 'retry-scheduled' })
    })
    this.connectionState = new RpcClientConnectionState({
      getEndpoint,
      initialListener: options.onStateChange,
      getReconnectAttempt: () => this.reconnect.getAttempt(),
      isClosed: () => this.intentionallyClosed
    })
    this.streams = new RpcClientStreamRegistry({
      nextId: () => this.nextId(),
      getState: () => this.connectionState.get(),
      sendFrame: (frame) => this.sendFrame(frame)
    })
    this.requests = new RpcClientRequestTracker({
      nextId: () => this.nextId(),
      getState: () => this.connectionState.get(),
      waitForConnected: (timeoutMs) => this.connectionState.waitForConnected(timeoutMs),
      sendFrame: (frame) => this.sendFrame(frame)
    })
    this.liveness = new RpcSessionLivenessWatchdog({
      transport: 'direct',
      isLinkBusy: (framesArrived) => framesArrived,
      voluntaryProbeMinIntervalMs: DIRECT_FOREGROUND_PROBE_MIN_INTERVAL_MS,
      sendProbe: (identity, id) => identity === this.livenessSession && this.sendLivenessProbe(id),
      terminate: (identity) => {
        if (identity === this.livenessSession && this.socketSession === this.livenessSession) {
          this.socketClose.forceClose(this.livenessSession)
        }
      },
      onTimeout: this.connectionLog.livenessTimeout
    })
    this.socketFactory = new RpcClientSocketFactory({
      endpoint,
      deviceToken,
      serverPublicKeyB64,
      prepareDeviceKeyAuth: options.prepareDeviceKeyAuth,
      getCurrentSocket: () => this.socketSession?.socket ?? null,
      getState: () => this.getState(),
      getReconnectAttempt: () => this.getReconnectAttempt(),
      getLastConnectedAt: () => this.getLastConnectedAt(),
      isIntentionallyClosed: () => this.intentionallyClosed,
      emitLog: this.connectionLog.emit,
      onHandshakeStarted: () => this.connectionState.publish('handshaking'),
      onAuthenticated: (session) => this.handleAuthenticated(session),
      rejectUnverifiedRoute: options.routes?.rejectUnverifiedRoute,
      onDeviceKeyFallbackToToken: options.routes?.retryWithToken,
      onAuthRejected: (reason) => this.authenticationRetry.reject(reason),
      onRpcResponse: (session, response) => this.handleRpcResponse(session, response),
      onBinary: (bytes) => this.streams.handleBinary(bytes),
      onAuthenticatedInbound: (session) => this.liveness.noteAuthenticatedInbound(session),
      onClosed: (session, closeCode) => this.socketClose.handle(session, closeCode),
      onForcedClose: (session) => this.socketClose.forceClose(session)
    })
    this.authenticationRetry = new RpcClientAuthenticationRetry({
      getEndpoint,
      stopLiveness: () => this.stopLiveness(),
      emitWarning: (message, detail) =>
        this.connectionLog.emit('warn', message, detail, { code: 'authentication-rejected' }),
      retry: (reason) => this.retryAuthentication(reason),
      latchFailure: (reason) => this.latchAuthenticationFailure(reason)
    })
    this.socketClose = new RpcClientSocketCloseController({
      connectionState: this.connectionState,
      advanceRoute: () => this.options.routes?.advance() ?? false,
      reconnect: this.reconnect,
      requests: this.requests,
      streams: this.streams,
      socketFactory: this.socketFactory,
      authenticationRetry: this.authenticationRetry,
      getCurrentSession: () => this.socketSession,
      clearCurrentSession: () => (this.socketSession = null),
      getAuthenticationGeneration: () => this.authenticationGeneration,
      isIntentionallyClosed: () => this.intentionallyClosed,
      stopLiveness: (session) => this.stopLiveness(session),
      emitWarning: (message, detail, evidence) =>
        this.connectionLog.emit('warn', message, detail, evidence)
    })
    this.openConnection()
  }

  sendRequest: RpcClient['sendRequest'] = (...args) => this.requests.sendRequest(...args)

  subscribe: RpcClient['subscribe'] = (...args) => this.streams.subscribe(...args)

  updateTerminalSubscriptionViewport: RpcClient['updateTerminalSubscriptionViewport'] = (...args) =>
    this.streams.updateTerminalViewport(...args)

  getState = (): ConnectionState => this.connectionState.get()
  getDirectEndpoint = (): string => this.endpoint
  holdsRelayForRoutes = (): boolean => this.options.routes?.holdsRelay ?? false

  getReconnectAttempt = (): number => this.reconnect.getAttempt()

  getLastConnectedAt = (): number | null => this.connectionState.getLastConnectedAt()

  getLastInboundAt = (): number | null => this.liveness.getLastInboundAt() || null

  getTranscriptHashB64 = (): string | null => this.socketSession?.getTranscriptHashB64() ?? null

  isDeviceKeyAuthenticated = (): boolean => this.socketSession?.isDeviceKeyAuthenticated() ?? false

  getAuthenticatedDeviceKeyId = (): string | null =>
    this.socketSession?.getAuthenticatedDeviceKeyId() ?? null

  onStateChange = (listener: (state: ConnectionState) => void): (() => void) =>
    this.connectionState.addListener(listener)

  // The watchdog starts before capability negotiation, when a probe cannot be written yet.
  readonly probeLivenessNow = (): void =>
    void (this.getState() === 'connected' && this.liveness.probeCurrentDecisively())

  notifyForeground(reason: ForegroundNudgeReason = 'focus'): void {
    if (this.intentionallyClosed) {
      return
    }
    const state = this.getState()
    if (state === 'connected') {
      if (this.livenessSession) {
        if (reason === 'app-resume') {
          this.reconnect.noteConnectedAppResume()
        }
        probeForegroundDirectSession(this.liveness, this.livenessSession, this.endpoint, reason)
      }
      return
    }
    if (reason === 'network-change') {
      this.reconnect.retryAfterNetworkHint(
        (followUp) => this.retryConnection(reason, followUp),
        state === 'reconnecting'
      )
    } else {
      this.retryConnection(reason)
    }
  }

  private retryConnection(reason: ForegroundNudgeReason, followUp = false): void {
    const state = this.getState()
    const dialing = this.socketSession
    const dialAgeMs = Date.now() - this.socketFactory.getDialStartedAt()
    if (this.intentionallyClosed || !this.reconnect.canRetryFromHint(reason, dialAgeMs)) {
      return
    }
    if (reason !== 'focus' && dialing && isStaleForegroundDial(state, dialAgeMs, followUp)) {
      this.socketClose.forceClose(dialing, { scheduleReconnect: false })
    }
    const currentState = this.getState()
    if (reason === 'app-resume') {
      this.reconnect.noteAppResume(currentState === 'reconnecting')
    }
    if (currentState === 'reconnecting') {
      this.reconnect.redialNow(reason, followUp)
    }
  }

  close(): void {
    this.intentionallyClosed = true
    this.reconnect.cancel()
    const session = this.socketSession
    session?.clearTimers()
    this.stopLiveness()
    session?.close()
    this.socketSession = null
    session?.clearKey()
    this.connectionState.publish('disconnected')
    this.requests.rejectAll('Client closed', { deliveryUnknown: true })
  }

  private openConnection(): void {
    if (this.intentionallyClosed) {
      return
    }
    if (this.options.routes && isAppInBackground()) {
      this.connectionState.publish('reconnecting')
      return
    }
    const target = this.options.routes?.begin()
    this.endpoint = target?.endpoint ?? this.endpoint
    this.connectionState.publish('connecting')
    this.socketSession = this.socketFactory.open(this.endpoint, target?.timeoutMs)
  }

  private handleAuthenticated(session: RpcClientSocketSession): void {
    this.livenessSession = session
    this.liveness.start(session)
    const generation = ++this.authenticationGeneration
    negotiateMobileRuntimeCapabilities({
      sendRequest: (m, p) => this.requests.sendAuthenticatedRequest(m, p, 5_000),
      hostId: this.options.hostId,
      checkStatus: this.options.routes?.checkStatus,
      current: () => this.socketSession === session && this.authenticationGeneration === generation,
      onReady: (incompatible) => {
        if (this.options.routes && !this.options.routes.accepts(this.endpoint)) {
          this.socketClose.forceClose(session)
          return
        }
        this.options.routes?.authenticated(incompatible)
        this.reconnect.authenticated()
        this.authenticationRetry.accepted()
        this.connectionState.publish('connected')
        this.connectionLog.connected()
        if (!this.options.routes?.incompatible) {
          this.streams.replayAfterAuthentication()
        }
      },
      onFailure: () => this.socketClose.forceClose(session)
    })
  }

  private handleRpcResponse(session: RpcClientSocketSession, response: RpcResponse): void {
    if (response.id.startsWith(LIVENESS_REQUEST_ID_PREFIX)) {
      this.reconnect.clearConnectedAppResume()
      this.liveness.noteProbeReply(session, response.id)
      return
    }
    if (!response.ok && response.error.code === 'unauthorized') {
      // Settle this correlated refusal before marking other written requests unknown.
      this.requests.resolve(response)
      return this.authenticationRetry.reject(AUTH_REJECTED)
    }
    if (!this.streams.handleResponse(response)) {
      this.requests.resolve(response)
    }
  }

  private stopLiveness(session?: RpcClientSocketSession): void {
    if (this.livenessSession && (!session || this.livenessSession === session)) {
      this.liveness.stop(this.livenessSession)
      this.livenessSession = null
    }
  }

  private retryAuthentication(reason: string): void {
    if (this.options.routes?.refused()) {
      this.latchAuthenticationFailure(reason)
      return
    }
    const closing = this.socketSession
    this.socketSession = null
    closing?.clearKey()
    this.streams.markForReplay()
    this.requests.rejectAll(reason, { deliveryUnknown: true })
    closing?.close()
    this.connectionState.publish('reconnecting')
    this.reconnect.schedule()
  }

  private latchAuthenticationFailure(reason: string): void {
    this.intentionallyClosed = true
    this.reconnect.cancel()
    this.socketSession?.close()
    this.socketSession = null
    this.connectionState.publish('auth-failed')
    this.requests.rejectAll(reason, { deliveryUnknown: true })
  }

  // The one place a direct request gains its credential and its caller's envelope.
  private sendFrame(frame: RpcRequestFrame): boolean {
    const wireToken = this.socketSession?.isDeviceKeyAuthenticated() ? undefined : this.deviceToken
    return this.socketSession?.sendEncrypted(buildDirectRpcWireRequest(frame, wireToken)) ?? false
  }

  private sendLivenessProbe(id: string): boolean {
    return this.getState() === 'connected' && this.sendFrame(livenessProbeFrame(id))
  }

  private nextId = (): string => `rpc-${++this.requestCounter}-${Date.now()}`
}
