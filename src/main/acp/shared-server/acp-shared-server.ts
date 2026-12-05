// One multiplexed ACP stdio process serving many concurrent chat leases over a single JSON-RPC peer.
import { randomUUID } from 'node:crypto'
import type {
  ManagedProviderProcess,
  ProviderProcessExit
} from '../../provider-process/managed-provider-process'
import type { ProviderSpawnAbsence } from '../../provider-process/provider-executable-missing'
import type { ProviderAcquisitionConnection } from '../../provider-process/provider-acquisition-starts'
import type { AuthenticateResponse, InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpAgentConnectionOptions } from '../process/acp-agent-connection'
import { callAcpSession } from '../protocol/acp-session-call'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpJsonRpcPeer } from '../transport/acp-json-rpc-peer'
import { AcpSharedServerKeep } from './acp-shared-server-keep'
import type { AcpSharedServerSpec } from './acp-shared-server-key'
import { AcpSharedServerLease } from './acp-shared-server-lease'
import * as sharedProcess from './acp-shared-server-process'
import { AcpSharedServerSessionRouter } from './acp-shared-server-session-router'
import type * as serverTypes from './acp-shared-server-types'

const HANDSHAKE_TIMEOUT_MS = 60_000
const MAX_LATE_CREATE_CLEANUP_HANDLERS = 256

export class AcpSharedServer
  implements serverTypes.AcpSharedServerHost, ProviderAcquisitionConnection
{
  readonly leases = new Set<AcpSharedServerLease>()
  readonly relayPlacement: serverTypes.AcpSharedServerConfig['relayPlacement']
  readonly keep: AcpSharedServerKeep | null
  private readonly router = new AcpSharedServerSessionRouter()
  private readonly exitListeners = new Set<() => void>()
  private readonly managed: serverTypes.AcpSharedServerProcess
  private readonly peer: AcpJsonRpcPeer
  private readonly authPromises = new Map<string, Promise<AuthenticateResponse>>()
  private initialized?: Promise<InitializeResponse>
  private initializeInFlight = false
  private authInFlightCount = 0
  private retireMode: serverTypes.AcpSharedServerRetireMode | null = null
  private loginInvalidatedState = false
  private closing = false
  private closeInFlight: Promise<boolean> | null = null
  private error?: Error
  private processError?: Error
  private lost?: Error
  private finishExit?: () => void
  private outputEndTimer?: ReturnType<typeof setTimeout>
  readonly spawned: Promise<void>

  constructor(
    readonly spec: AcpSharedServerSpec,
    private readonly config: serverTypes.AcpSharedServerConfig
  ) {
    this.relayPlacement = config.relayPlacement
    this.managed =
      config.managed ?? sharedProcess.startSharedServerProcess(spec.launch, config.spawnProcess)
    const { child } = this.managed
    this.peer = sharedProcess.createSharedServerPeer({
      child,
      router: this.router,
      onDiagnostic: config.onDiagnostic,
      onOutputEndTimer: (timer) => (this.outputEndTimer = timer),
      onClose: (err) => this.onPeerClosed(err),
      onProcessError: (err) => (this.processError ??= err)
    })
    this.spawned = sharedProcess.awaitSharedServerSpawn(child)
    this.keep = config.relay
      ? new AcpSharedServerKeep(
          {
            leases: this.leases,
            router: this.router,
            peer: this.peer,
            authPromises: this.authPromises,
            isExited: () => this.exited,
            close: () => this.close(),
            setInitialized: (p) => (this.initialized = p),
            onHandBack: () => {
              this.closing = true
              this.peer.close(new AcpConnectionClosedError())
              this.router.clear()
            }
          },
          config.relay,
          config.parsedKeep ?? null
        )
      : null
    this.managed.onExit((exit) => this.onProcessExit(exit))
  }

  get pid(): number | undefined {
    return this.managed.child.pid
  }
  get closed(): boolean {
    return this.closing || this.peer.closed || this.exited
  }
  get retired(): boolean {
    return this.retireMode !== null
  }
  get loginInvalidated(): boolean {
    return this.loginInvalidatedState
  }
  get hasActiveLeases(): boolean {
    return [...this.leases].some((lease) => !lease.closed)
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

  stderrTail = (): string => sharedProcess.redactSharedServerStderr(this.managed)

  attachLease(
    options: AcpAgentConnectionOptions,
    keep?: serverTypes.AcpSharedLeaseKeepInput
  ): AcpSharedServerLease {
    const lease = new AcpSharedServerLease(
      this,
      options,
      this.config.sessionCloseTimeoutMs,
      keep?.workload ?? (this.relayPlacement && randomUUID()),
      keep
    )
    this.leases.add(lease)
    return lease
  }

  retireIfSolo(lease: AcpSharedServerLease): void {
    // Only retire when no sibling lease is active so a degraded retry never overlaps a live sibling.
    if ([...this.leases].some((other) => other !== lease && !other.closed)) {
      return
    }
    this.markRetired()
  }

  drain = (loginInvalidated = false): void => {
    if (loginInvalidated) {
      this.loginInvalidatedState = true
    }
    this.markRetired('drain')
  }

  retireForOrphan = (): void => this.markRetired('guard')

  retireForUnprovenClose(): Promise<boolean> {
    this.markRetired('drain')
    return !this.exited && !this.hasActiveLeases ? this.close() : Promise.resolve(this.exited)
  }

  waitForStop(): Promise<boolean> {
    if (this.exited) {
      return Promise.resolve(true)
    }
    return this.closeInFlight ?? (!this.hasActiveLeases ? this.close() : Promise.resolve(false))
  }

  onLeaseDetached = (): void => {
    if ((this.retireMode !== null || this.closed) && !this.hasActiveLeases) {
      this.config.onFreed(this)
    }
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
      this.initialized = sharedProcess
        .initializeSharedServerPeer(this.peer, this.config, timeoutMs)
        .catch((err) => {
          this.initialized = undefined
          this.markRetired()
          throw err
        })
        .finally(() => {
          this.initializeInFlight = false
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
    const promise = sharedProcess
      .authenticateSharedServerPeer(this.peer, methodId, timeoutMs)
      .catch((err) => {
        this.authPromises.delete(methodId)
        this.markRetired()
        throw err
      })
      .finally(() => {
        this.authInFlightCount = Math.max(0, this.authInFlightCount - 1)
      })
    this.authPromises.set(methodId, promise)
    return promise
  }

  invoke: serverTypes.AcpSharedServerHost['invoke'] = (_l, m, p, s, a, r, t = null, o) =>
    this.keep ? this.keep.invoke(m, p, s, a, r, t, o) : callAcpSession(this.peer, m, p, s, a, r, t, o)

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
  reserveClosingSession = (sessionId: string, lease: AcpSharedServerLease): boolean =>
    this.router.reserveClosing(sessionId, lease)
  releaseClosingSession = (sessionId: string, lease: AcpSharedServerLease): void =>
    this.router.releaseClosing(sessionId, lease)

  onExit(listener: () => void): void {
    if (this.exited) {
      listener()
      return
    }
    this.exitListeners.add(listener)
  }

  close(error: Error = new AcpConnectionClosedError()): Promise<boolean> {
    if (this.closeInFlight) {
      return this.closeInFlight
    }
    this.closing ||= this.managed.rootVerdict !== 'exited'
    clearTimeout(this.outputEndTimer)
    this.finishExit?.()
    this.peer.drainNotifications(error)
    const done = this.managed
      .close()
      .then((result) => result.root === 'exited')
      .finally(() => {
        if (this.closeInFlight === done) {
          this.closeInFlight = null
        }
        this.peer.close(error)
      })
    this.closeInFlight = done
    this.markRetired()
    this.config.onStopping?.(this, done)
    return done
  }

  private markRetired(mode: serverTypes.AcpSharedServerRetireMode = 'guard'): void {
    if (this.retireMode === mode || this.retireMode === 'drain') {
      return
    }
    if (this.retireMode === 'guard' && (mode !== 'drain' || this.closed || !this.hasActiveLeases)) {
      return
    }
    this.retireMode = mode
    this.config.onRetired?.(this, mode)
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
      const err = sharedProcess.sharedServerExitError({
        managed: this.managed,
        command: this.spec.launch.command,
        existingError: this.error,
        expected,
        exit
      })
      this.peer.close(err)
      this.keep?.dispose(err)
      this.router.clear()
      const active = Array.from(this.leases)
      this.leases.clear()
      active.forEach((lease) => lease.handleServerExited(err, exit, expected))
      sharedProcess.notifySharedServerExitListeners(this.exitListeners)
      void this.config.cleanupTemp?.().catch(() => undefined)
      this.config.onFreed(this)
    }
    if (this.closing || exit.processless || this.peer.closed) {
      finish()
    } else {
      this.finishExit = sharedProcess.afterProviderOutputDrains(
        this.managed.child.stdout,
        finish,
        this.managed.child
      )
    }
  }
}
