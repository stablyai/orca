import type { Socket } from 'node:net'
import * as token from './daemon-client-token'
import { randomUUID } from 'node:crypto'
import { encodeNdjson } from '../../../../shared/json-stream/main-process-ndjson-framer'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { NOTIFY_PREFIX } from '../../protocol/daemon-rpc-contract'
import { DaemonRequestNotWrittenError, DaemonProtocolError } from '../../protocol/daemon-errors'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import * as writeSettlement from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import * as sock from './daemon-client-socket-connect'
import { DaemonClientListeners } from './daemon-client-listener-registry'
import * as helloHandshake from './daemon-client-hello-handshake'
export type { DaemonClientOptions } from './daemon-client-hello-handshake'
import { DaemonPendingRequests } from './daemon-client-pending-requests'
import * as ndjson from './daemon-client-ndjson-readers'
import { writeNotifyWithSettlement } from './daemon-client-notify-settlement'
import { abortHistorySeedTransfer, requestDaemonRpc } from './daemon-client-rpc-request'

const CONNECT_TIMEOUT_MS = 5000
const CONNECTION_ATTEMPT_WAIT_MS = CONNECT_TIMEOUT_MS * 4
const REQUEST_TIMEOUT_MS = 30000
const NOTIFY_SETTLEMENT_TIMEOUT_MS = 5000

export class DaemonClient {
  readonly socketPath: string
  readonly tokenPath: string
  readonly protocolVersion: number
  readonly clientId = randomUUID()
  private readonly checkControlIdentity: helloHandshake.DaemonClientOptions['assertControlIdentity']

  private controlSocket: Socket | null = null
  private streamSocket: Socket | null = null
  private connected = false
  private disconnectArmed = false
  // Ignore old-socket close events after reconnect so they cannot tear down the new connection.
  private connectionGeneration = 0
  // Share connection attempts across concurrent pane spawns.
  private connectingPromise: Promise<void> | null = null
  private connectionAttemptGeneration = 0
  private daemonIdentity: DaemonEndpointIdentity | null = null
  private lastHelloDaemonIdentity: DaemonEndpointIdentity | null = null
  private authenticatedStartKey: Buffer | null = null
  private daemonResizeModel: string | null | undefined
  private controlCapabilities: helloHandshake.DaemonControlCapabilities | null = null
  private observedAuthenticatedDisconnect = false
  /** Until cleared, this connection refuses spawns, and losing it counts as a deliberate `disconnect`. */
  heldGeneration: number | null = null

  private pendingRequests = new DaemonPendingRequests()
  private eventListeners = new DaemonClientListeners<(event: unknown) => void>()
  private disconnectedListeners = new DaemonClientListeners<() => void>()
  private connectionClosedListeners = new DaemonClientListeners<(explicit: boolean) => void>()
  readonly legacyReleaseListeners = new Set<(retained: boolean) => void>()
  /** Run after each completed hello; `getDaemonIdentity()` then names the daemon start it reached. */
  readonly connectedListeners = new DaemonClientListeners<() => void>()
  private requestCounter = 0
  private cleanupSocketListeners: (() => void) | null = null

  constructor(opts: helloHandshake.DaemonClientOptions) {
    this.socketPath = opts.socketPath
    this.tokenPath = opts.tokenPath
    this.protocolVersion = opts.protocolVersion ?? PROTOCOL_VERSION
    this.checkControlIdentity = opts.assertControlIdentity
  }

  isConnected = (): boolean => this.connected

  getDaemonIdentity(): DaemonEndpointIdentity | null {
    return this.daemonIdentity ? { ...this.daemonIdentity } : null
  }

  /** Freshest authenticated hello identity observed on this client, preserved across disconnects. */
  getLastHelloDaemonIdentity(): DaemonEndpointIdentity | null {
    return this.lastHelloDaemonIdentity ? { ...this.lastHelloDaemonIdentity } : null
  }

  getLastAuthenticatedConnectionGeneration = (): number => this.connectionGeneration

  getAuthenticatedConnectionGeneration = (): number | null =>
    this.daemonIdentity ? this.connectionGeneration : null

  /** Purpose-separated key bound to this connection's authenticated daemon start. */
  deriveStartKey(purpose: string): { launchNonce: string; key: Buffer } | null {
    const key = this.connected ? this.authenticatedStartKey : null
    return token.derivePurposeStartKey(key, this.daemonIdentity?.launchNonce, purpose)
  }
  /**
   * The last daemon's resize model, kept through a disconnect (the next hello replaces it): null is
   * an older daemon, undefined that no daemon has answered yet.
   */
  getDaemonResizeModel = (): string | null | undefined => this.daemonResizeModel
  supportsVisibleProjectionSnapshot = (): boolean =>
    this.controlCapabilities?.visibleProjectionSnapshots === true
  supportsInputFocusClaim = (): boolean => this.controlCapabilities?.inputFocusClaim === true
  hasObservedAuthenticatedDisconnect = (): boolean => this.observedAuthenticatedDisconnect

  async ensureConnected(): Promise<void> {
    return this.ensureConnectedWithTimeout(CONNECT_TIMEOUT_MS, false)
  }

  async ensureConnectedWithin(timeoutMs: number): Promise<void> {
    return this.ensureConnectedWithTimeout(timeoutMs, true)
  }

  private async ensureConnectedWithTimeout(
    timeoutMs: number,
    sharedBudget: boolean
  ): Promise<void> {
    if (this.connected) {
      return
    }
    if (this.connectingPromise) {
      // Teardown shares one deadline; normal connects allow separate socket and handshake budgets.
      const waiterTimeoutMs = sharedBudget ? timeoutMs : CONNECTION_ATTEMPT_WAIT_MS
      return sock.waitForDaemonConnectionAttempt(this.connectingPromise, waiterTimeoutMs)
    }

    this.connectingPromise = this.doConnect(timeoutMs, sharedBudget)
    try {
      await this.connectingPromise
    } finally {
      this.connectingPromise = null
    }
  }

  private async doConnect(timeoutMs: number, sharedBudget: boolean): Promise<void> {
    const attemptGeneration = this.connectionAttemptGeneration
    const hello = {
      token: token.readDaemonClientToken(this.tokenPath),
      protocolVersion: this.protocolVersion,
      clientId: this.clientId
    }
    // A shared budget is the caller's wall-clock bound (quit, teardown, launch): a freeze mid-step is tolerated but still spends it.
    const deadlineMs = Date.now() + timeoutMs
    const remainingMs = (): number =>
      sharedBudget ? Math.max(1, deadlineMs - Date.now()) : timeoutMs
    const sendHello = (socket: Socket, role: 'control' | 'stream') =>
      helloHandshake.sendDaemonHello({ ...hello, socket, role, timeoutMs: remainingMs() })
    const pendingListenerCleanups: (() => void)[] = []
    const cleanupPendingListeners = () => pendingListenerCleanups.splice(0).forEach((fn) => fn())

    try {
      const pendingControlSocket = await sock.connectDaemonSocket(this.socketPath, remainingMs())
      this.assertConnectionAttemptCurrent(attemptGeneration, pendingControlSocket)
      this.controlSocket = pendingControlSocket
      const controlHello = await sendHello(pendingControlSocket, 'control')
      this.assertConnectionAttemptCurrent(attemptGeneration, this.controlSocket)
      this.checkControlIdentity?.(controlHello.identity)
      pendingListenerCleanups.push(
        ndjson.attachControlResponseReader(
          this.controlSocket,
          (r) => this.pendingRequests.settle(r),
          controlHello.remainder
        )
      )

      const controlBootstrap = sock.watchControlSocketBootstrap(
        this.controlSocket,
        sock.connectDaemonSocket
      )
      pendingListenerCleanups.push(controlBootstrap.stop)
      const pendingStreamSocket = await controlBootstrap.connect(this.socketPath, remainingMs())
      this.assertConnectionAttemptCurrent(attemptGeneration, pendingStreamSocket)
      this.streamSocket = pendingStreamSocket
      const streamHello = await controlBootstrap.race(sendHello(pendingStreamSocket, 'stream'))
      this.assertConnectionAttemptCurrent(attemptGeneration, this.streamSocket)
      if (!helloHandshake.sameDaemonIdentity(controlHello.identity, streamHello.identity)) {
        this.checkControlIdentity?.(streamHello.identity)
        throw new DaemonProtocolError('Daemon identity changed during connection')
      }
      const identity = controlHello.identity
      if (identity && streamHello.identity?.retainedForChats) {
        identity.retainedForChats = true
      }
      const streamReader = ndjson.attachStreamEventReader(this.streamSocket, streamHello, (ev) => {
        if (ev.event === 'retainedForChats' && identity) {
          identity.retainedForChats = true
          if (this.daemonIdentity === identity) {
            this.legacyReleaseListeners.forEach((notify) => notify(true))
          }
        }
        this.eventListeners.each((listener) => listener(ev))
      })
      pendingListenerCleanups.push(streamReader.detach)

      this.assertConnectionAttemptCurrent(attemptGeneration)
      this.authenticatedStartKey = token.replaceAuthenticatedStartBaseKey(
        this.authenticatedStartKey,
        hello.token,
        identity?.launchNonce
      )
      this.connected = true
      this.observedAuthenticatedDisconnect = false
      this.daemonIdentity = identity
      this.lastHelloDaemonIdentity = identity ? { ...identity } : this.lastHelloDaemonIdentity
      this.daemonResizeModel = controlHello.resizeModel
      this.controlCapabilities = controlHello.capabilities
      this.disconnectArmed = true
      const gen = ++this.connectionGeneration
      pendingListenerCleanups.push(
        sock.armDaemonSocketCloseHandlers(
          this.controlSocket,
          this.streamSocket,
          () => this.handleDisconnect(gen),
          streamReader.drainBuffered
        )
      )
      controlBootstrap.stop()
      this.cleanupSocketListeners = cleanupPendingListeners
      this.connectedListeners.eachIsolated((listener) => listener())
      if (identity?.retainedForChats) {
        this.legacyReleaseListeners.forEach((notify) => notify(true))
      }
    } catch (error) {
      cleanupPendingListeners()
      this.resetTransport()
      throw error
    }
  }

  async request<T = unknown>(
    type: string,
    payload: unknown,
    timeoutMs = REQUEST_TIMEOUT_MS,
    signal?: AbortSignal
  ): Promise<T> {
    if (!this.connected || !this.controlSocket) {
      // No socket is a transport failure, distinct from a daemon refusing the request.
      throw new DaemonRequestNotWrittenError()
    }
    const generation = this.connectionGeneration

    return requestDaemonRpc<T>({
      socket: this.controlSocket,
      pendingRequests: this.pendingRequests,
      id: `req-${++this.requestCounter}`,
      type,
      payload,
      timeoutMs,
      ...(signal ? { signal } : {}),
      unmatchedCancelGraceMs: NOTIFY_SETTLEMENT_TIMEOUT_MS,
      isHeld: this.heldGeneration !== null,
      abortSeedTransfer: (transfer) => abortHistorySeedTransfer(this, transfer),
      onCreateCancellationFailure: () => this.handleDisconnect(generation),
      settleCreateCancellation: (sessionId, requestId) =>
        this.request<{ canceled: boolean }>(
          'cancelCreateOrAttach',
          { sessionId, requestId },
          // Outlasts the caller's two waits, so a late answer still counts.
          NOTIFY_SETTLEMENT_TIMEOUT_MS * 3
        )
    })
  }

  // Why: fire-and-forget writes need a local delivery signal to trigger dead-endpoint recovery.
  notify(type: string, payload: unknown): boolean {
    if (!this.connected || !this.controlSocket) {
      return false
    }

    const id = `${NOTIFY_PREFIX}${++this.requestCounter}`
    const msg = { id, type, ...(payload !== undefined ? { payload } : {}) }
    try {
      this.controlSocket.write(encodeNdjson(msg))
      return true
    } catch {
      // Notifications are best-effort; an oversized payload must not tear down the caller.
      return false
    }
  }

  async notifyWithSettlement(
    type: string,
    payload: unknown,
    timeoutMs = NOTIFY_SETTLEMENT_TIMEOUT_MS
  ): Promise<writeSettlement.WriteSettlement> {
    if (!this.connected || !this.controlSocket) {
      return writeSettlement.writeRefused('endpoint_disconnected')
    }

    const id = `${NOTIFY_PREFIX}${++this.requestCounter}`
    const socket = this.controlSocket
    const generation = this.connectionGeneration
    return await writeNotifyWithSettlement({
      socket,
      message: { id, type, ...(payload !== undefined ? { payload } : {}) },
      timeoutMs,
      onUndeliverable: () => {
        if (this.controlSocket === socket && this.connectionGeneration === generation) {
          this.handleDisconnect(generation)
        }
      }
    })
  }

  onEvent = (listener: (event: unknown) => void): (() => void) => this.eventListeners.add(listener)
  onDisconnected = (listener: () => void): (() => void) => this.disconnectedListeners.add(listener)
  /** Includes a deliberate disconnect, which should not trigger automatic reconnection. */
  onConnectionClosed = (listener: (explicit: boolean) => void): (() => void) =>
    this.connectionClosedListeners.add(listener)
  disconnect = (): void => this.resetTransport(true)
  /** Fails in-flight requests whose callers retry after a `disconnect`, but keeps the connection. */
  abandonRetryable = (): void => this.pendingRequests.abandonRetryable()

  private assertConnectionAttemptCurrent(attemptGeneration: number, socket?: Socket): void {
    if (attemptGeneration === this.connectionAttemptGeneration) {
      return
    }
    socket?.destroy()
    throw new DaemonProtocolError('Disconnected')
  }

  private handleDisconnect(generation: number): void {
    if (!this.disconnectArmed || generation !== this.connectionGeneration) {
      return
    }
    if (generation === this.heldGeneration) {
      this.disconnect()
      return
    }
    this.observedAuthenticatedDisconnect ||= this.daemonIdentity !== null
    this.daemonResizeModel = null
    this.resetTransport(false)
    this.disconnectedListeners.each((listener) => listener())
  }

  private resetTransport(explicit?: boolean): void {
    this.disconnectArmed = false
    this.connected = false
    this.daemonIdentity = null
    this.authenticatedStartKey = token.clearStartKey(this.authenticatedStartKey)
    this.controlCapabilities = null
    if (explicit !== undefined) {
      this.connectionAttemptGeneration++
      this.cleanupSocketListeners?.()
      this.cleanupSocketListeners = null
      this.pendingRequests.rejectAll(explicit ? 'Disconnected' : 'Connection lost')
    }
    this.controlSocket?.destroy()
    this.streamSocket?.destroy()
    this.controlSocket = null
    this.streamSocket = null
    if (explicit !== undefined) {
      this.connectionClosedListeners.eachIsolated((listener) => listener(explicit))
    }
  }
}
