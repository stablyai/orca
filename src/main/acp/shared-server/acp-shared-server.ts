// One multiplexed ACP stdio process serving many concurrent chat leases over a single JSON-RPC peer.
import type { z } from 'zod'
import {
  afterProviderOutputDrains,
  PROVIDER_EXIT_OUTPUT_DRAIN_MS
} from '../../provider-process/provider-exit-output-drain'
import type {
  ManagedProviderProcess,
  ProviderProcessExit
} from '../../provider-process/managed-provider-process'
import type { ProviderSpawnAbsence } from '../../provider-process/provider-executable-missing'
import type { ProviderAcquisitionConnection } from '../../provider-process/provider-acquisition-starts'
import type {
  AuthenticateResponse,
  ClientCapabilities,
  Implementation,
  InitializeResponse
} from '../generated/acp-protocol.generated'
import type { AcpAgentConnectionOptions } from '../process/acp-agent-connection'
import { callAcpSession, type AcpSessionCallOptions } from '../protocol/acp-session-call'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import { AcpJsonRpcPeer } from '../transport/acp-json-rpc-peer'
import { resolveAcpPeerOptions } from '../transport/acp-peer-limits'
import type { AcpSharedServerSpec } from './acp-shared-server-key'
import { AcpSharedServerLease } from './acp-shared-server-lease'
import {
  authenticateSharedServerPeer,
  awaitSharedServerSpawn,
  initializeSharedServerPeer,
  notifySharedServerExitListeners,
  redactSharedServerStderr,
  sharedServerExitError,
  startSharedServerProcess
} from './acp-shared-server-process'
import { AcpSharedServerSessionRouter } from './acp-shared-server-session-router'
import type {
  AcpSharedServerHost,
  AcpSharedServerProcess,
  SpawnAcpSharedServerProcess
} from './acp-shared-server-types'

const HANDSHAKE_TIMEOUT_MS = 60_000
const MAX_LATE_CREATE_CLEANUP_HANDLERS = 256

export class AcpSharedServer implements AcpSharedServerHost, ProviderAcquisitionConnection {
  readonly leases = new Set<AcpSharedServerLease>()
  private readonly router = new AcpSharedServerSessionRouter()
  private readonly exitListeners = new Set<() => void>()
  private readonly managed: AcpSharedServerProcess
  private readonly peer: AcpJsonRpcPeer
  private readonly authPromises = new Map<string, Promise<AuthenticateResponse>>()
  private initialized?: Promise<InitializeResponse>
  private initializeInFlight = false
  private authInFlightCount = 0
  private retiredFlag = false
  private closing = false
  private error?: Error
  private processError?: Error
  private lost?: Error
  private finishExit?: () => void
  private outputEndTimer?: ReturnType<typeof setTimeout>
  readonly spawned: Promise<void>

  constructor(
    readonly spec: AcpSharedServerSpec,
    private readonly config: {
      clientInfo?: Implementation
      clientCapabilities?: ClientCapabilities
      onFreed: (server: AcpSharedServer) => void
      onRetired?: (server: AcpSharedServer) => void
      onStopping?: (server: AcpSharedServer, done: Promise<boolean>) => void
      onDiagnostic?: (message: string) => void
      spawnProcess?: SpawnAcpSharedServerProcess
      cleanupTemp?: () => Promise<void>
      handshakeTimeoutMs?: number
      sessionCloseTimeoutMs?: number
    }
  ) {
    this.managed = startSharedServerProcess(spec.launch, config.spawnProcess)
    const { child } = this.managed
    this.peer = new AcpJsonRpcPeer(
      child.stdout,
      child.stdin,
      {
        onRequest: (method, params, context) => this.router.routeRequest(method, params, context),
        onNotification: (method, params) => this.router.routeNotification(method, params),
        onDiagnostic: config.onDiagnostic,
        onOutputEnd: (_err, finish) => {
          this.outputEndTimer = setTimeout(finish, PROVIDER_EXIT_OUTPUT_DRAIN_MS)
          this.outputEndTimer.unref()
        },
        onClose: (err) => this.onPeerClosed(err)
      },
      resolveAcpPeerOptions({ closeOnInputEnd: false })
    )
    this.spawned = awaitSharedServerSpawn(child)
    child.on('error', (err) => {
      this.processError ??= err
      this.peer.close(err)
    })
    child.stderr.on('error', (err) => this.peer.close(err))
    this.managed.onExit((exit) => this.onProcessExit(exit))
  }

  get pid(): number | undefined {
    return this.managed.child.pid
  }
  get closed(): boolean {
    return this.closing || this.peer.closed || this.exited
  }
  get retired(): boolean {
    return this.retiredFlag
  }
  get exited(): boolean {
    return this.managed.rootVerdict === 'exited'
  }
  get spawnAbsence(): ProviderSpawnAbsence | null {
    return this.managed.spawnAbsence
  }
  get exitStatus(): ProviderProcessExit | null {
    return this.managed.exitStatus
  }
  get lastCloseResult(): Readonly<ManagedProviderProcess['lastCloseResult']> {
    return this.managed.lastCloseResult
  }
  get lostBeforeExit(): Error | undefined {
    return this.lost
  }

  stderrTail = (): string => redactSharedServerStderr(this.managed)

  attachLease(options: AcpAgentConnectionOptions): AcpSharedServerLease {
    const lease = new AcpSharedServerLease(this, options, this.config.sessionCloseTimeoutMs)
    this.leases.add(lease)
    return lease
  }

  retireIfSolo(lease: AcpSharedServerLease): void {
    // Only retire when no sibling lease is active so a degraded retry never overlaps a live sibling.
    if (this.leases.size > 1 || (this.leases.size === 1 && !this.leases.has(lease))) {
      return
    }
    this.markRetired()
  }

  releaseLease(lease: AcpSharedServerLease): void {
    this.leases.delete(lease)
    // If every waiter left while initialize/authenticate was still hung, tear down instead of wedging retries.
    if (this.leases.size === 0 && (this.initializeInFlight || this.authInFlightCount > 0)) {
      this.markRetired()
    }
    this.config.onFreed(this)
  }

  initialize(): Promise<InitializeResponse> {
    if (!this.initialized) {
      this.initializeInFlight = true
      const timeoutMs = this.config.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS
      this.initialized = initializeSharedServerPeer(this.peer, this.config, timeoutMs)
        .then((res) => {
          this.initializeInFlight = false
          return res
        })
        .catch((err) => {
          this.initializeInFlight = false
          this.initialized = undefined
          this.markRetired()
          throw err
        })
    }
    return this.initialized
  }

  authenticate(methodId: string): Promise<AuthenticateResponse> {
    const existing = this.authPromises.get(methodId)
    if (existing) {
      return existing
    }
    this.authInFlightCount += 1
    const timeoutMs = this.config.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS
    const promise = authenticateSharedServerPeer(this.peer, methodId, timeoutMs)
      .then((res) => {
        this.authInFlightCount = Math.max(0, this.authInFlightCount - 1)
        return res
      })
      .catch((err) => {
        this.authInFlightCount = Math.max(0, this.authInFlightCount - 1)
        this.authPromises.delete(methodId)
        this.markRetired()
        throw err
      })
    this.authPromises.set(methodId, promise)
    return promise
  }

  invoke<T>(
    _lease: AcpSharedServerLease,
    method: string,
    params: unknown,
    schema: z.ZodType<T>,
    answered: ((signedIn: boolean) => void) | undefined,
    received?: (response: T) => void,
    timeoutMs: number | null = null,
    options?: AcpSessionCallOptions
  ): Promise<T> {
    return callAcpSession(this.peer, method, params, schema, answered, received, timeoutMs, options)
  }

  requestRaw = (
    method: string,
    params: unknown,
    timeoutMs: number | null = null,
    onId?: (id: number) => void
  ): Promise<unknown> =>
    this.peer.request(method, params, {
      timeoutMs,
      ...(onId ? { onId } : {}),
      ...(timeoutMs === null ? {} : { onTimeout: 'cancel' as const })
    })

  notify = (method: string, params: unknown): Promise<void> => this.peer.notify(method, params)
  abandonRequests(
    entries: Iterable<{ id: number; onLateReply?: (result: unknown, hasResult: boolean) => void }>,
    error: Error
  ): void {
    for (const entry of entries) {
      this.peer.calls.abandon(entry.id, error, entry.onLateReply)
    }
    // Never silently drop orphan session/new cleanup handlers while keeping the server reusable.
    if (this.peer.calls.lateResultCount >= MAX_LATE_CREATE_CLEANUP_HANDLERS) {
      this.markRetired()
    }
  }
  beginSessionCreate = (): void => this.router.beginSessionCreate()
  endSessionCreate = (): void => this.router.endSessionCreate()
  registerSession = (sessionId: string, lease: AcpSharedServerLease) =>
    this.router.register(sessionId, lease)
  unregisterSession = (sessionId: string, lease: AcpSharedServerLease): void =>
    this.router.unregister(sessionId, lease)

  onExit(listener: () => void): void {
    if (this.exited) {
      listener()
      return
    }
    this.exitListeners.add(listener)
  }

  close(error: Error = new AcpConnectionClosedError()): Promise<boolean> {
    this.closing ||= this.managed.rootVerdict !== 'exited'
    this.markRetired()
    clearTimeout(this.outputEndTimer)
    this.finishExit?.()
    this.peer.drainNotifications(error)
    const done = this.managed
      .close()
      .then((result) => result.root === 'exited')
      .finally(() => this.peer.close(error))
    this.config.onStopping?.(this, done)
    return done
  }

  private markRetired(): void {
    if (this.retiredFlag) {
      return
    }
    this.retiredFlag = true
    this.config.onRetired?.(this)
  }

  private onPeerClosed(err: Error): void {
    if (
      !this.error &&
      !this.closing &&
      this.managed.rootVerdict !== 'exited' &&
      err !== this.processError
    ) {
      this.lost = err
    }
    this.error ??= err
    if (this.closing || this.managed.rootVerdict === 'exited') {
      return
    }
    this.markRetired()
    void this.close(err).catch(() => undefined)
    for (const lease of this.leases) {
      lease.handleServerLost(err)
    }
  }

  private onProcessExit(exit: ProviderProcessExit): void {
    const expected = this.closing
    const finish = (): void => {
      clearTimeout(this.outputEndTimer)
      const err = sharedServerExitError({
        managed: this.managed,
        command: this.spec.launch.command,
        existingError: this.error,
        expected,
        exit
      })
      this.peer.close(err)
      this.router.clear()
      const active = Array.from(this.leases)
      this.leases.clear()
      active.forEach((lease) => lease.handleServerExited(err, exit, expected))
      notifySharedServerExitListeners(this.exitListeners)
      void this.config.cleanupTemp?.().catch(() => undefined)
      this.config.onFreed(this)
    }
    if (this.closing || exit.processless || this.peer.closed) {
      finish()
    } else {
      this.finishExit = afterProviderOutputDrains(
        this.managed.child.stdout,
        finish,
        this.managed.child
      )
    }
  }
}
