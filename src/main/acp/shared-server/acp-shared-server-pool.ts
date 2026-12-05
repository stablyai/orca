// Pools shared ACP servers by deterministic launch key so concurrent chats and workers multiplex
// onto one server process per account/launch config instead of running crash-recovery on each other.
import { createAcpAgentConnection } from '../process/acp-agent-connection'
import type { AcpSharedServerRetireScope } from '../launch/acp-launch-contract'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { AcpKeptServers } from './acp-shared-server-kept-servers'
import * as serverKey from './acp-shared-server-key'
import type { AcpSharedServer } from './acp-shared-server'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import { awaitWithAbort, closeAdapterWithSharedServers } from './acp-shared-server-process'
import {
  antigravityRelayOwnershipEnabled,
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
  private readonly idleTimers = new serverKey.AcpSharedServerIdleTimers<AcpSharedServer>()
  private readonly guard = new AcpSharedServerRetirementGuard()
  private readonly retireUnsubscribers = new Set<() => void>()
  private readonly retiredStarts = new Set<Promise<unknown>>()
  private readonly unprovenRelays = new Set<serverTypes.AcpUnprovenRelayOwner>()
  private readonly kept: AcpKeptServers | null
  private closed = false

  constructor(private readonly config: AcpSharedServerPoolConfig = {}) {
    if (config.relayOwnership) {
      this.kept = new AcpKeptServers({
        config,
        isClosed: () => this.closed,
        onFreed: (s) => this.onServerFreed(s),
        onRetired: (s, m) => this.onServerRetired(s, m),
        onStopping: (s, d) => this.trackStopping(s, d),
        registerReattached: (s) => this.servers.set(s.spec.key, s),
        remove: (s) => this.remove(s)
      })
      this.kept.subscribe(() => this.servers.values()).forEach((u) => this.retireUnsubscribers.add(u))
    } else {
      this.kept = null
    }
  }

  async open(input: AcpSharedServerOpenInput): Promise<AcpSharedServerLease> {
    this.assertOpen(input)
    checkSharedRelayFrontPin(this.config.relayOwnership, input)
    const readLoginRevision = (): number | undefined =>
      typeof input.loginRevision === 'function' ? input.loginRevision() : input.loginRevision
    let currentAccountKey = input.accountKey
    const open = this.guard.beginOpen(currentAccountKey, readLoginRevision() !== undefined)
    let needsRefresh = false
    try {
      for (;;) {
        if (needsRefresh) {
          needsRefresh = false
          currentAccountKey = await this.guard.refreshOpenAccount(
            open,
            currentAccountKey,
            readLoginRevision,
            input.refreshAccountKey,
            () => this.assertOpen(input),
            input.signal
          )
        } else {
          this.guard.resetOpen(open, currentAccountKey, readLoginRevision() !== undefined)
        }
        const loginRevision = readLoginRevision()
        this.guard.setOpenIdentity(open, currentAccountKey, loginRevision !== undefined)
        const spec = await awaitWithAbort(
          serverKey.resolveSharedServerOpenSpec(input, loginRevision, currentAccountKey),
          input.signal
        )
        this.assertOpen(input)
        const waited = await this.guard.awaitForKey(
          spec.key,
          () => this.closed,
          () => this.assertOpen(input),
          input.signal
        )
        this.assertOpen(input)
        if (waited || this.guard.hasLiveForKey(spec.key) || open.retired) {
          needsRefresh = open.retired
          continue
        }
        if (this.kept && input.sessionId) {
          const keptRun = await this.kept.openKept(input.sessionId, spec, input)
          if (keptRun) {
            return this.attachForChat(keptRun.server, input, { workload: keptRun.workload, specKey: spec.key })
          }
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
            register: (server) => (this.servers.set(spec.key, server), this.kept?.noteServer(server)),
            onUnproven: (managed) => this.trackUnproven(managed),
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
          this.assertOpen(input)
        } catch (error) {
          if (server) {
            this.onServerFreed(server)
          }
          throw error
        }
        if (
          !server ||
          entry.state.retired ||
          readLoginRevision() !== spec.loginRevision ||
          open.retired
        ) {
          if (server) {
            server.drain()
            this.onServerFreed(server)
          }
          needsRefresh = true
          continue
        }
        if (
          this.guard.isDraining(server) ||
          ((server.closed || server.retired) && joinedExistingStart) ||
          this.guard.hasLiveForKey(spec.key)
        ) {
          this.onServerFreed(server)
          continue
        }
        return this.attachForChat(server, input)
      }
    } finally {
      this.guard.endOpen(open)
    }
  }

  /** Drains matching pooled and pending starts: idle roots stop immediately, active siblings finish cleanly. */
  retireMatching(
    predicate: (spec: serverKey.AcpSharedServerSpec) => boolean,
    scope: AcpSharedServerRetireScope = 'all'
  ): void {
    this.guard.recordRetire(scope)
    for (const server of Array.from(this.servers.values())) {
      if (predicate(server.spec)) {
        server.drain(true)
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
  watchRetire(
    subscribe?: (listener: (scope: AcpSharedServerRetireScope) => void) => () => void
  ): void {
    if (!subscribe || this.closed) {
      return
    }
    this.retireUnsubscribers.add(
      subscribe((scope) =>
        this.retireMatching((spec) => serverKey.matchesSharedServerRetireScope(spec, scope), scope)
      )
    )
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
    const results = await Promise.allSettled([
      ...[...all].map((server) => (this.kept ? this.kept.closeServer(server) : server.close())),
      ...[...this.unprovenRelays].map((owner) => owner.close())
    ])
    all.forEach((server) => server.exited && this.guard.clearExited(server))
    return results.every((result) => result.status === 'fulfilled' && result.value === true)
  }

  private trackUnproven(owner: serverTypes.AcpUnprovenRelayOwner): void {
    this.unprovenRelays.add(owner)
    owner.onExit(() => this.unprovenRelays.delete(owner))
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

  private assertOpen(input: Pick<AcpSharedServerOpenInput, 'closedBeforeSpawn' | 'signal'>): void {
    serverKey.assertSharedServerPoolOpen(this.closed, input.closedBeforeSpawn, input.signal)
  }

  private attachForChat(
    server: AcpSharedServer,
    input: AcpSharedServerOpenInput,
    keptRun?: { workload: string; specKey: string }
  ): AcpSharedServerLease {
    this.idleTimers.cancel(server)
    return attachSharedServerLease(server, input, keptRun)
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
    this.idleTimers.schedule(server, this.config.idleStopMs ?? DEFAULT_IDLE_STOP_MS, () =>
      this.kept ? this.kept.onIdle(server, () => this.stopServer(server)) : this.stopServer(server)
    )
  }

  private stopServer(server: AcpSharedServer): void {
    this.remove(server)
    void server.close().catch(() => false)
  }

  private trackStopping(server: AcpSharedServer, done: Promise<boolean>): void {
    this.remove(server)
    this.guard.trackStopping(server, done)
  }

  private remove(server: AcpSharedServer): void {
    this.idleTimers.cancel(server)
    this.kept?.forget(server)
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
          relayOwnership: antigravityRelayOwnershipEnabled(deps.spec.agent)
        })
      : undefined)
  pool?.watchRetire(deps.spec.launchAccount?.onSharedServersRetire)
  return pool
}
