// Pools shared ACP servers by deterministic launch key so concurrent chats and workers multiplex
// onto one server process per account/launch config instead of running crash-recovery on each other.
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { providerRelayRouteInstalled } from '../../provider-relay/app-provider-relays'
import { takeAcpKeptVersionSkip } from '../launch/acp-launch-version'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import * as serverKey from './acp-shared-server-key'
import { AcpKeptServers } from './acp-shared-server-kept-servers'
import type { AcpSharedServer } from './acp-shared-server'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import { awaitWithAbort, closeAdapterWithSharedServers } from './acp-shared-server-process'
import {
  awaitPoolPendingStart,
  closeAllPoolServers,
  handlePoolServerFreed,
  handlePoolServerRetired,
  openPoolKeptServer,
  poolRetireScopeMatcher,
  resolvePoolForAdapter,
  retirePoolServers
} from './acp-shared-server-pool-lifecycle'
import {
  attachSharedServerLease,
  checkSharedRelayFrontPin,
  startAcpSharedServer,
  type AcpSharedServerPoolConfig
} from './acp-shared-server-start'
import { AcpSharedServerRetirementGuard } from './acp-shared-server-retirement-guard'
import type * as serverTypes from './acp-shared-server-types'

export type AcpSharedServerOpenInput = serverTypes.AcpSharedServerOpenInput
export { closeAdapterWithSharedServers }

const DEFAULT_IDLE_STOP_MS = 60_000

type PendingStart = {
  promise: Promise<AcpSharedServer | null>
  spec: serverKey.AcpSharedServerSpec
  state: { waiters: number; retired: boolean }
}

export class AcpSharedServerPool {
  private readonly servers = new Map<string, AcpSharedServer>()
  private readonly starting = new Map<string, PendingStart>()
  private readonly idleTimers = new Map<AcpSharedServer, ReturnType<typeof setTimeout>>()
  private readonly guard = new AcpSharedServerRetirementGuard()
  private readonly retireUnsubscribers = new Set<() => void>()
  private readonly retiredStarts = new Set<Promise<unknown>>()
  private readonly unprovenRelays = new Set<serverTypes.AcpSharedServerProcess>()
  private readonly retireGen = { all: 0, direct: 0 }
  private closed = false
  readonly kept: AcpKeptServers

  constructor(private readonly config: AcpSharedServerPoolConfig = {}) {
    this.kept = new AcpKeptServers({
      config: this.config,
      isClosed: () => this.closed,
      registerReattached: (s) =>
        this.servers.has(s.spec.key)
          ? this.guard.markDraining(s)
          : void this.servers.set(s.spec.key, s),
      remove: this.remove,
      onFreed: this.onServerFreed,
      onRetired: this.onServerRetired,
      onStopping: this.trackStopping
    })
    this.kept
      .subscribe(() => new Set([...this.servers.values(), ...this.guard.allGuarded()]))
      .forEach((unsub) => this.retireUnsubscribers.add(unsub))
  }

  async open(input: AcpSharedServerOpenInput): Promise<AcpSharedServerLease> {
    checkSharedRelayFrontPin(this.config.relayOwnership, input)
    const versionSkipped = input.sessionId ? takeAcpKeptVersionSkip(input.sessionId) : false
    const readLoginRevision = (): number | undefined =>
      typeof input.loginRevision === 'function' ? input.loginRevision() : input.loginRevision
    for (;;) {
      this.assertOpen(input.closedBeforeSpawn, input.signal)
      const { all: startAll, direct: startDirect } = this.retireGen
      const baseSpec = await awaitWithAbort(
        serverKey.resolveSharedServerOpenSpec(input, readLoginRevision()),
        input.signal
      )
      const relaying = Boolean(
        this.config.relayOwnership && !this.config.spawnProcess && providerRelayRouteInstalled()
      )
      if (relaying && input.sessionId) {
        const sessionId = input.sessionId
        const kept = await openPoolKeptServer({
          openKept: () => this.kept.openKept(sessionId, baseSpec, input),
          signal: input.signal,
          relayOwnership: this.config.relayOwnership,
          assertOpen: () => this.assertOpen(input.closedBeforeSpawn, input.signal),
          onFreed: (s) => this.onServerFreed(s)
        })
        if (kept) {
          return this.attachForChat(kept.server, input, kept.workload)
        }
      }
      if (versionSkipped || input.keptOnly) {
        throw new AgentSessionPreSpawnError(new Error('agent_kept_running_gone'))
      }
      const spec =
        input.keepable === false && relaying
          ? { ...baseSpec, key: `${baseSpec.key}:app` }
          : baseSpec
      const retiredDuringOpen = (): boolean =>
        spec.loginRevision !== undefined
          ? this.retireGen.all !== startAll || this.retireGen.direct !== startDirect
          : spec.accountKey !== undefined && this.retireGen.all !== startAll
      this.assertOpen(input.closedBeforeSpawn, input.signal)
      const waited = await this.guard.awaitForKey(
        spec.key,
        () => this.closed,
        () => this.assertOpen(input.closedBeforeSpawn, input.signal),
        input.signal
      )
      this.assertOpen(input.closedBeforeSpawn, input.signal)
      // Recompute spec after retirement waits or a matching login invalidation.
      if (waited || this.guard.hasLiveForKey(spec.key) || retiredDuringOpen()) {
        continue
      }
      const existing = this.servers.get(spec.key)
      if (existing && !existing.closed && !existing.retired) {
        if (readLoginRevision() !== spec.loginRevision) {
          existing.drain()
          continue
        }
        return this.attachForChat(existing, input)
      }
      let entry = this.starting.get(spec.key)
      const joinedExistingStart = entry !== undefined
      if (entry) {
        entry.state.waiters += 1
      } else {
        const state = { waiters: 1, retired: false }
        const promise = startAcpSharedServer(spec, input, this.config, state, {
          isClosed: () => this.closed,
          register: (s) => (this.servers.set(spec.key, s), this.kept.noteServer(s)),
          onUnproven: (m) => this.trackUnproven(m),
          onFreed: this.onServerFreed,
          onRetired: this.onServerRetired,
          onStopping: this.trackStopping
        }).finally(() => {
          if (this.starting.get(spec.key)?.promise === promise) {
            this.starting.delete(spec.key)
          }
        })
        entry = { promise, spec, state }
        this.starting.set(spec.key, entry)
      }
      const server = await awaitPoolPendingStart({
        promise: entry.promise,
        signal: input.signal,
        relayOwnership: this.config.relayOwnership,
        leave: () => this.leaveStart(spec.key, entry),
        onFreed: (s) => this.onServerFreed(s)
      })
      try {
        this.assertOpen(input.closedBeforeSpawn, input.signal)
      } catch (error) {
        if (server) {
          this.onServerFreed(server)
        }
        throw error
      }
      if (!server) {
        continue
      }
      if (
        entry.state.retired ||
        readLoginRevision() !== spec.loginRevision ||
        retiredDuringOpen()
      ) {
        server.drain()
        this.onServerFreed(server)
        continue
      }
      const stale =
        this.guard.isDraining(server) ||
        ((server.closed || server.retired) && joinedExistingStart) ||
        this.guard.hasLiveForKey(spec.key)
      if (stale) {
        this.onServerFreed(server)
        continue
      }
      return this.attachForChat(server, input)
    }
  }

  retireMatching(
    predicate: (spec: serverKey.AcpSharedServerSpec) => boolean,
    scope: 'direct' | 'all' = 'all'
  ): void {
    this.retireGen[scope] += 1
    retirePoolServers({
      servers: this.servers,
      starting: this.starting,
      guard: this.guard,
      predicate,
      evictStart: (k) => this.evictStart(k, this.starting.get(k))
    })
  }

  watchRetire(subscribe?: (listener: (scope: 'direct' | 'all') => void) => () => void): void {
    if (subscribe && !this.closed) {
      this.retireUnsubscribers.add(
        subscribe((scope) => this.retireMatching(poolRetireScopeMatcher(scope), scope))
      )
    }
  }

  closeAll(): Promise<boolean> {
    this.closed = true
    this.retireUnsubscribers.forEach((unsub) => unsub())
    this.retireUnsubscribers.clear()
    return closeAllPoolServers({
      starting: this.starting.values(),
      retiredStarts: this.retiredStarts,
      waitForKept: () => this.kept.waitForPending(),
      servers: this.servers.values(),
      guard: this.guard,
      unprovenRelays: this.unprovenRelays,
      removeAndForget: (s) => (this.remove(s), this.kept.forget(s))
    })
  }

  private trackUnproven(managed: serverTypes.AcpSharedServerProcess): void {
    if (managed.rootVerdict !== 'exited') {
      this.unprovenRelays.add(managed)
      managed.onExit(() => this.unprovenRelays.delete(managed))
    }
  }

  private evictStart(key: string, entry: PendingStart | undefined): void {
    if (!entry || this.config.relayOwnership) {
      return
    }
    if (this.starting.get(key) === entry) {
      this.starting.delete(key)
    }
    const pending = entry.promise.catch(() => null)
    this.retiredStarts.add(pending)
    void pending.finally(() => this.retiredStarts.delete(pending))
  }

  private leaveStart(key: string, entry: PendingStart): void {
    if (--entry.state.waiters <= 0 && this.starting.get(key) === entry) {
      this.evictStart(key, entry)
    }
  }

  private assertOpen(closedBeforeSpawn?: () => void, signal?: AbortSignal): void {
    if (this.closed) {
      throw new AcpConnectionClosedError('ACP shared server pool is closed')
    }
    closedBeforeSpawn?.()
    if (signal?.aborted) {
      throw new AcpConnectionClosedError('ACP shared server open aborted')
    }
  }

  private attachForChat(
    server: AcpSharedServer,
    input: AcpSharedServerOpenInput,
    keptWorkload?: string
  ): AcpSharedServerLease {
    clearTimeout(this.idleTimers.get(server))
    this.idleTimers.delete(server)
    return attachSharedServerLease(server, input, keptWorkload)
  }

  private onServerRetired = (s: AcpSharedServer, mode: serverTypes.AcpSharedServerRetireMode) =>
    handlePoolServerRetired({
      server: s,
      mode,
      guard: this.guard,
      kept: this.kept,
      remove: this.remove,
      stop: this.stopServer
    })

  private onServerFreed = (server: AcpSharedServer) =>
    handlePoolServerFreed({
      server,
      poolClosed: this.closed,
      idleStopMs: this.config.idleStopMs ?? DEFAULT_IDLE_STOP_MS,
      idleTimers: this.idleTimers,
      guard: this.guard,
      kept: this.kept,
      remove: this.remove,
      stop: this.stopServer
    })

  private stopServer = (server: AcpSharedServer): void => {
    this.remove(server)
    void server.close().catch(() => false)
  }

  private trackStopping = (server: AcpSharedServer, done: Promise<boolean>): void => {
    this.remove(server)
    this.guard.trackStopping(server, done)
  }

  private remove = (server: AcpSharedServer): void => {
    clearTimeout(this.idleTimers.get(server))
    this.idleTimers.delete(server)
    if (this.servers.get(server.spec.key) === server) {
      this.servers.delete(server.spec.key)
    }
  }
}

/** Returns the adapter's shared server pool when its spec opts in and uses the real connection. */
export const resolveAcpSharedServerPool = (
  deps: Pick<AcpStructuredSessionAdapterDeps, 'spec' | 'connect' | 'sharedServerPool'>
): AcpSharedServerPool | undefined =>
  resolvePoolForAdapter(deps, (config) => new AcpSharedServerPool(config))
