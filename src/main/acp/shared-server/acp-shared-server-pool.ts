// Pools shared ACP servers by deterministic launch key so concurrent chats and workers multiplex
// onto one server process per account/launch config instead of running crash-recovery on each other.
import { createAcpAgentConnection } from '../process/acp-agent-connection'
import { setProviderRelayRunPlacement } from '../../provider-relay/app-provider-relays'
import {
  launchProviderRelayFrontPin,
  refuseUnrelayedFront
} from '../../provider-relay/provider-relay-front-pins'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import * as serverKey from './acp-shared-server-key'
import type { AcpSharedServer } from './acp-shared-server'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import { awaitWithAbort, closeAdapterWithSharedServers } from './acp-shared-server-process'
import { startAcpSharedServer, type AcpSharedServerPoolConfig } from './acp-shared-server-start'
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
  private readonly retireGen = { all: 0, direct: 0 }
  private closed = false

  constructor(private readonly config: AcpSharedServerPoolConfig = {}) {}

  async open(input: AcpSharedServerOpenInput): Promise<AcpSharedServerLease> {
    if (this.config.relayOwnership && input.sessionId) {
      const chat = { chatKey: input.sessionId }
      refuseUnrelayedFront(chat, launchProviderRelayFrontPin(chat, input.launch.env), null)
    }
    const readLoginRevision = (): number | undefined =>
      typeof input.loginRevision === 'function' ? input.loginRevision() : input.loginRevision
    for (;;) {
      this.assertOpen(input.closedBeforeSpawn, input.signal)
      const { all: startAll, direct: startDirect } = this.retireGen
      const spec = await awaitWithAbort(
        serverKey.resolveSharedServerOpenSpec(input, readLoginRevision()),
        input.signal
      )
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
          register: (server) => this.servers.set(spec.key, server),
          onFreed: (server) => this.onServerFreed(server),
          onRetired: (server, mode) => this.onServerRetired(server, mode),
          onStopping: (server, done) => this.trackStopping(server, done)
        }).finally(() => {
          if (this.starting.get(spec.key)?.promise === promise) {
            this.starting.delete(spec.key)
          }
        })
        entry = { promise, spec, state }
        this.starting.set(spec.key, entry)
      }
      let server: AcpSharedServer | null
      let waitedForStart = false
      try {
        server = await awaitWithAbort(entry.promise, input.signal)
      } catch (error) {
        const freed = entry.promise.then(
          (s) => s && this.onServerFreed(s),
          () => undefined
        )
        if (this.config.relayOwnership) {
          this.leaveStart(spec.key, entry)
          waitedForStart = true
          await freed
        }
        throw error
      } finally {
        if (!waitedForStart) {
          this.leaveStart(spec.key, entry)
        }
      }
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

  /** Drains matching pooled and pending starts: idle roots stop immediately, active siblings finish cleanly. */
  retireMatching(
    predicate: (spec: serverKey.AcpSharedServerSpec) => boolean,
    scope: 'direct' | 'all' = 'all'
  ): void {
    this.retireGen[scope] += 1
    for (const server of Array.from(this.servers.values())) {
      if (predicate(server.spec)) {
        server.drain()
      }
    }
    for (const [key, entry] of Array.from(this.starting.entries())) {
      if (!predicate(entry.spec)) {
        continue
      }
      entry.state.retired = true
      this.evictStart(key, entry)
    }
    this.guard.drainMatching(predicate)
  }

  /** Subscribes this pool to a login-invalidation source, auto-unsubscribed on `closeAll()`. */
  watchRetire(subscribe?: (listener: (scope: 'direct' | 'all') => void) => () => void): void {
    if (!subscribe || this.closed) {
      return
    }
    const matcher = (scope: 'direct' | 'all') => (spec: serverKey.AcpSharedServerSpec) =>
      scope === 'direct'
        ? spec.loginRevision !== undefined
        : spec.accountKey !== undefined || spec.loginRevision !== undefined
    this.retireUnsubscribers.add(subscribe((scope) => this.retireMatching(matcher(scope), scope)))
  }

  /** Stops all active, idle, draining, retired, and still-stopping shared servers on adapter shutdown. */
  async closeAll(): Promise<boolean> {
    this.closed = true
    this.retireUnsubscribers.forEach((unsub) => unsub())
    this.retireUnsubscribers.clear()
    this.guard.wakeAll()
    await Promise.allSettled([
      ...[...this.starting.values()].map((entry) => entry.promise),
      ...this.retiredStarts
    ])
    const all = new Set([...this.servers.values(), ...this.guard.allGuarded()])
    all.forEach((server) => this.remove(server))
    const results = await Promise.allSettled([...all].map((server) => server.close()))
    all.forEach((server) => server.exited && this.guard.clearExited(server))
    return results.every((result) => result.status === 'fulfilled' && result.value === true)
  }

  private evictStart(key: string, entry: PendingStart): void {
    if (this.config.relayOwnership) {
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
    entry.state.waiters -= 1
    if (entry.state.waiters <= 0 && this.starting.get(key) === entry) {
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
    input: AcpSharedServerOpenInput
  ): AcpSharedServerLease {
    this.cancelIdleStop(server)
    const lease = server.attachLease(input.options)
    if (input.sessionId && server.relayPlacement && lease.leaseId) {
      setProviderRelayRunPlacement(input.sessionId, {
        ...server.relayPlacement,
        workload: lease.leaseId
      })
    }
    return lease
  }

  private onServerRetired(
    server: AcpSharedServer,
    mode: serverTypes.AcpSharedServerRetireMode
  ): void {
    this.remove(server)
    if (server.exited) {
      return
    }
    if (mode === 'drain' && server.hasActiveLeases) {
      this.guard.markDraining(server)
      return
    }
    this.guard.markRetired(server)
    if (!server.hasActiveLeases) {
      this.stopServer(server)
    }
  }

  private onServerFreed(server: AcpSharedServer): void {
    if (server.exited) {
      this.remove(server)
      this.guard.clearExited(server)
      return
    }
    if ((server.retired || server.closed || this.closed) && !server.hasActiveLeases) {
      this.stopServer(server)
      return
    }
    if (server.leases.size > 0 || this.idleTimers.has(server)) {
      return
    }
    const timer = setTimeout(() => {
      this.idleTimers.delete(server)
      if (server.leases.size === 0 && !server.exited) {
        this.stopServer(server)
      }
    }, this.config.idleStopMs ?? DEFAULT_IDLE_STOP_MS)
    timer.unref?.()
    this.idleTimers.set(server, timer)
  }

  private stopServer(server: AcpSharedServer): void {
    this.remove(server)
    void server.close().catch(() => false)
  }

  private trackStopping(server: AcpSharedServer, done: Promise<boolean>): void {
    this.remove(server)
    this.guard.trackStopping(server, done)
  }

  private cancelIdleStop(server: AcpSharedServer): void {
    clearTimeout(this.idleTimers.get(server))
    this.idleTimers.delete(server)
  }

  private remove(server: AcpSharedServer): void {
    this.cancelIdleStop(server)
    if (this.servers.get(server.spec.key) === server) {
      this.servers.delete(server.spec.key)
    }
  }
}

/** Returns the adapter's shared server pool when its spec opts in and uses the real connection. */
export function resolveAcpSharedServerPool(
  deps: Pick<AcpStructuredSessionAdapterDeps, 'spec' | 'connect' | 'sharedServerPool'>
): AcpSharedServerPool | undefined {
  const pool =
    deps.sharedServerPool ??
    (deps.spec.sharedServer && deps.connect === createAcpAgentConnection
      ? new AcpSharedServerPool({
          relayOwnership:
            deps.spec.agent === 'antigravity' &&
            Boolean(process.env.ORCA_E2E_USER_DATA_DIR) &&
            process.env.ORCA_E2E_AGY_RELAY_OWNERSHIP === '1'
        })
      : undefined)
  pool?.watchRetire(deps.spec.launchAccount?.onSharedServersRetire)
  return pool
}
