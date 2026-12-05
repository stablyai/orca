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
import type { AcpSharedServerSpec } from './acp-shared-server-key'
import type { AcpSharedServerKeep } from './acp-shared-server-keep'
import { AcpSharedServerLease } from './acp-shared-server-lease'
import { AcpSharedServerLifecycle } from './acp-shared-server-lifecycle-ops'
import {
  awaitSharedServerSpawn,
  createSharedServerPeer,
  redactSharedServerStderr,
  startSharedServerProcess
} from './acp-shared-server-process'
import { AcpSharedServerSessionRouter } from './acp-shared-server-session-router'
import type {
  AcpSharedServerConfig,
  AcpSharedServerHost,
  AcpSharedServerProcess,
  AcpSharedServerRetireMode
} from './acp-shared-server-types'

const MAX_LATE_CREATE_CLEANUP_HANDLERS = 256

export class AcpSharedServer implements AcpSharedServerHost, ProviderAcquisitionConnection {
  readonly leases = new Set<AcpSharedServerLease>()
  readonly relayPlacement: AcpSharedServerConfig['relayPlacement']
  readonly keep?: AcpSharedServerKeep
  private readonly router = new AcpSharedServerSessionRouter()
  private readonly exitListeners = new Set<() => void>()
  private readonly managed: AcpSharedServerProcess
  private readonly peer: AcpJsonRpcPeer
  private readonly lifecycle: AcpSharedServerLifecycle
  private retireMode: AcpSharedServerRetireMode | null = null
  readonly spawned: Promise<void>

  constructor(
    readonly spec: AcpSharedServerSpec,
    private readonly config: AcpSharedServerConfig
  ) {
    this.relayPlacement = config.relayPlacement
    this.managed = config.managed ?? startSharedServerProcess(spec.launch, config.spawnProcess)
    const { managed } = this
    const { child } = managed
    let earlyOutputEndTimer: ReturnType<typeof setTimeout> | undefined
    let earlyPeerClose: Error | undefined
    let earlyProcessError: Error | undefined
    this.peer = createSharedServerPeer({
      child,
      router: this.router,
      onDiagnostic: config.onDiagnostic,
      onOutputEndTimer: (timer) => {
        if (this.lifecycle) {
          this.lifecycle.outputEndTimer = timer
        } else {
          earlyOutputEndTimer = timer
        }
      },
      onClose: (err) => {
        if (this.lifecycle) {
          this.lifecycle.onPeerClosed(err)
        } else {
          earlyPeerClose ??= err
        }
      },
      onProcessError: (err) => {
        if (this.lifecycle) {
          this.lifecycle.processError ??= err
        } else {
          earlyProcessError ??= err
        }
      }
    })
    this.lifecycle = new AcpSharedServerLifecycle({
      spec,
      config,
      managed,
      peer: this.peer,
      router: this.router,
      leases: this.leases,
      exitListeners: this.exitListeners,
      get exited() {
        return managed.rootVerdict === 'exited'
      },
      markRetired: () => this.markRetired(),
      onFreed: () => this.config.onFreed(this),
      onStopping: (done) => this.config.onStopping?.(this, done),
      requestCloseSession: (sessionId) => this.requestRaw('session/close', { sessionId }, 5_000)
    })
    this.keep = this.lifecycle.keep
    if (earlyOutputEndTimer) {
      this.lifecycle.outputEndTimer = earlyOutputEndTimer
    }
    if (earlyProcessError) {
      this.lifecycle.processError ??= earlyProcessError
    }
    if (earlyPeerClose) {
      this.lifecycle.onPeerClosed(earlyPeerClose)
    }
    this.spawned = awaitSharedServerSpawn(child)
    this.managed.onExit((exit) => this.lifecycle.onProcessExit(exit))
  }

  get pid(): number | undefined {
    return this.managed.child.pid
  }
  get closed(): boolean {
    return this.lifecycle.closing || this.peer.closed || this.exited
  }
  get retired(): boolean {
    return this.retireMode !== null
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
    return this.lifecycle.lost
  }

  stderrTail = (): string => redactSharedServerStderr(this.managed)

  attachLease(
    options: AcpAgentConnectionOptions,
    meta?: { sessionId?: string; keepable?: boolean; keptWorkload?: string }
  ): AcpSharedServerLease {
    const lease = new AcpSharedServerLease(
      this,
      options,
      this.config.sessionCloseTimeoutMs,
      meta?.keptWorkload ?? (this.relayPlacement && randomUUID()),
      meta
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

  drain = (): void => this.markRetired('drain')
  retireForOrphan = (): void => this.markRetired('guard')

  retireForUnprovenClose(): Promise<boolean> {
    this.markRetired('drain')
    return !this.exited && !this.hasActiveLeases ? this.close() : Promise.resolve(this.exited)
  }

  waitForStop(): Promise<boolean> {
    if (this.exited) {
      return Promise.resolve(true)
    }
    return (
      this.lifecycle.closeInFlight ??
      (!this.hasActiveLeases ? this.close() : Promise.resolve(false))
    )
  }

  onLeaseDetached = (): void => {
    if ((this.retireMode !== null || this.closed) && !this.hasActiveLeases) {
      this.config.onFreed(this)
    }
  }

  releaseLease(lease: AcpSharedServerLease): void {
    this.leases.delete(lease)
    // If every waiter left while initialize/authenticate was still hung, tear down instead of wedging retries.
    if (this.leases.size === 0 && this.lifecycle.handshakeInFlight) {
      this.markRetired()
    }
    this.config.onFreed(this)
  }

  initialize = (): Promise<InitializeResponse> => this.lifecycle.initialize()
  authenticate = (methodId: string): Promise<AuthenticateResponse> =>
    this.lifecycle.authenticate(methodId)
  invoke: AcpSharedServerHost['invoke'] = (_l, m, p, s, a, r, t = null, o) =>
    callAcpSession(this.peer, m, p, s, a, r, t, o)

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

  close = (error: Error = new AcpConnectionClosedError()): Promise<boolean> =>
    this.lifecycle.close(error)

  detachAfterHandBack = (): void => this.lifecycle.detachAfterHandBack()

  private markRetired(mode: AcpSharedServerRetireMode = 'guard'): void {
    if (this.retireMode === mode || this.retireMode === 'drain') {
      return
    }
    if (this.retireMode === 'guard' && (mode !== 'drain' || this.closed || !this.hasActiveLeases)) {
      return
    }
    this.retireMode = mode
    this.config.onRetired?.(this, mode)
  }
}
