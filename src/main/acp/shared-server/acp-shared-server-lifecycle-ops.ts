import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import type { AuthenticateResponse, InitializeResponse } from '../generated/acp-protocol.generated'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpJsonRpcPeer } from '../transport/acp-json-rpc-peer'
import type { AcpSharedServerSpec } from './acp-shared-server-key'
import { AcpSharedServerKeep } from './acp-shared-server-keep'
import { AcpSharedServerKeepStateStore } from './acp-shared-server-keep-state'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import {
  afterProviderOutputDrains,
  authenticateSharedServerPeer,
  initializeSharedServerPeer,
  notifySharedServerExitListeners,
  sharedServerExitError
} from './acp-shared-server-process'
import type { AcpSharedServerSessionRouter } from './acp-shared-server-session-router'
import type { AcpSharedServerConfig, AcpSharedServerProcess } from './acp-shared-server-types'

const HANDSHAKE_TIMEOUT_MS = 60_000

export type SharedServerOpsHost = {
  readonly spec: AcpSharedServerSpec
  readonly config: AcpSharedServerConfig
  readonly managed: AcpSharedServerProcess
  readonly peer: AcpJsonRpcPeer
  readonly router: AcpSharedServerSessionRouter
  readonly leases: Set<AcpSharedServerLease>
  readonly exitListeners: Set<() => void>
  readonly exited: boolean
  markRetired: () => void
  onFreed: () => void
  onStopping: (done: Promise<boolean>) => void
  requestCloseSession: (sessionId: string) => Promise<unknown>
}

export class AcpSharedServerLifecycle {
  readonly keep?: AcpSharedServerKeep
  private readonly authPromises = new Map<string, Promise<AuthenticateResponse>>()
  private initialized?: Promise<InitializeResponse>
  private initializeInFlight = false
  private authInFlightCount = 0
  closing = false
  closeInFlight: Promise<boolean> | null = null
  error?: Error
  processError?: Error
  lost?: Error
  private finishExit?: () => void
  outputEndTimer?: ReturnType<typeof setTimeout>

  constructor(private readonly host: SharedServerOpsHost) {
    const { relay } = host.config
    if (!relay) {
      return
    }
    const initial = host.config.savedState ?? {
      specKey: host.spec.key,
      ...(host.spec.accountKey === undefined ? {} : { accountKey: host.spec.accountKey })
    }
    const store = new AcpSharedServerKeepStateStore(relay.folder.path, initial, host.config.logger)
    const keep = new AcpSharedServerKeep(
      {
        leases: host.leases,
        isExited: () => host.exited,
        close: () => this.close(),
        adoptEarlierPrompt: (id, settle) =>
          host.peer.calls.adoptEarlier(id, 'session/prompt', settle),
        closeSession: (sessionId) => host.requestCloseSession(sessionId)
      },
      relay.chatKey,
      relay.relayId,
      relay.child,
      store,
      relay.ackFloor,
      relay.reattached
    )
    this.keep = keep
    if (keep.reattached) {
      host.peer.calls.startAbove(keep.requestFloor)
    }
    relay.bindDurable(keep.durable)
    host.router.setFallback({
      observeNotification: (m, p) => keep.observeNotification(m, p),
      onNotification: (s, m, p) => keep.bufferUnclaimedNotification(s, m, p),
      onRequest: (s, m, p, ctx) => keep.parkUnclaimedRequest(s, m, p, ctx)
    })
  }

  get handshakeInFlight(): boolean {
    return this.initializeInFlight || this.authInFlightCount > 0
  }

  initialize(): Promise<InitializeResponse> {
    if (this.keep?.initializeResponse) {
      return Promise.resolve(this.keep.initializeResponse)
    }
    if (!this.initialized) {
      this.initializeInFlight = true
      const timeoutMs = this.host.config.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS
      this.initialized = initializeSharedServerPeer(this.host.peer, this.host.config, timeoutMs)
        .catch((err) => {
          this.initialized = undefined
          this.host.markRetired()
          throw err
        })
        .finally(() => {
          this.initializeInFlight = false
        })
    }
    return this.initialized
  }

  authenticate(methodId: string): Promise<AuthenticateResponse> {
    if (this.keep?.isAuthenticated(methodId)) {
      return Promise.resolve({})
    }
    const existing = this.authPromises.get(methodId)
    if (existing) {
      return existing
    }
    this.authInFlightCount += 1
    const timeoutMs = this.host.config.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS
    const promise = authenticateSharedServerPeer(this.host.peer, methodId, timeoutMs)
      .then((response) => {
        this.keep?.state.recordAuthenticated(methodId)
        return response
      })
      .catch((err) => {
        this.authPromises.delete(methodId)
        this.host.markRetired()
        throw err
      })
      .finally(() => {
        this.authInFlightCount = Math.max(0, this.authInFlightCount - 1)
      })
    this.authPromises.set(methodId, promise)
    return promise
  }

  close(error: Error = new AcpConnectionClosedError()): Promise<boolean> {
    if (this.keep?.handedOff || this.keep?.toDaemon) {
      return Promise.resolve(true)
    }
    if (this.closeInFlight) {
      return this.closeInFlight
    }
    this.closing ||= this.host.managed.rootVerdict !== 'exited'
    clearTimeout(this.outputEndTimer)
    this.finishExit?.()
    this.host.peer.drainNotifications(error)
    const done = this.host.managed
      .close()
      .then((result) => result.root === 'exited')
      .finally(() => {
        if (this.closeInFlight === done) {
          this.closeInFlight = null
        }
        this.host.peer.close(error)
      })
    this.closeInFlight = done
    this.host.markRetired()
    this.host.onStopping(done)
    return done
  }

  detachAfterHandBack(): void {
    const err = new AcpConnectionClosedError('ACP shared server handed back to its daemon')
    clearTimeout(this.outputEndTimer)
    this.finishExit?.()
    this.host.peer.close(err)
    this.keep?.disposeOnExit(err)
    this.host.router.clear()
    notifySharedServerExitListeners(this.host.exitListeners)
  }

  onPeerClosed(err: Error): void {
    if (this.keep?.handedOff || this.keep?.toDaemon) {
      return
    }
    const exited = this.host.managed.rootVerdict === 'exited'
    if (!this.error && !this.closing && !exited && err !== this.processError) {
      this.lost = err
    }
    this.error ??= err
    if (this.closing || exited) {
      return
    }
    this.host.markRetired()
    void this.close(err).catch(() => undefined)
    for (const lease of this.host.leases) {
      lease.handleServerLost(err)
    }
  }

  onProcessExit(exit: ProviderProcessExit): void {
    if (this.keep?.handedOff || this.keep?.toDaemon) {
      return
    }
    const expected = this.closing
    const finish = (): void => {
      clearTimeout(this.outputEndTimer)
      const err = sharedServerExitError({
        managed: this.host.managed,
        command: this.host.spec.launch.command,
        existingError: this.error,
        expected,
        exit
      })
      this.host.peer.close(err)
      this.keep?.disposeOnExit(err)
      this.host.router.clear()
      const active = Array.from(this.host.leases)
      this.host.leases.clear()
      active.forEach((lease) => lease.handleServerExited(err, exit, expected))
      notifySharedServerExitListeners(this.host.exitListeners)
      void this.host.config.cleanupTemp?.().catch(() => undefined)
      this.host.onFreed()
    }
    if (this.closing || exit.processless || this.host.peer.closed) {
      finish()
    } else {
      this.finishExit = afterProviderOutputDrains(
        this.host.managed.child.stdout,
        finish,
        this.host.managed.child
      )
    }
  }
}
