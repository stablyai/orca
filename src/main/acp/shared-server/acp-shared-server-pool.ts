// Pools shared ACP servers by deterministic launch key so concurrent chats and workers multiplex
// onto one server process per account/launch config instead of running crash-recovery on each other.
import { onProviderRelayQuit } from '../../provider-relay/app-provider-relays'
import type { AcpKeptSession } from '../process/acp-kept-session'
import type { AcpSharedServerRetireScope } from '../launch/acp-launch-contract'
import * as serverKey from './acp-shared-server-key'
import type { AcpSharedServer } from './acp-shared-server'
import { AcpKeptServers } from './acp-shared-server-kept-servers'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import { awaitWithAbort, closeAdapterWithSharedServers } from './acp-shared-server-process'
import {
  attachSharedServerLease,
  checkSharedRelayFrontPin,
  isRelayOwnershipEnabled,
  startAcpSharedServer,
  type AcpSharedServerPoolConfig
} from './acp-shared-server-start'
import { AcpSharedServerRetirementGuard } from './acp-shared-server-retirement-guard'
import { SharedServerSpecResolver } from './acp-shared-server-temp'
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
  private readonly specResolver = new SharedServerSpecResolver()
  private readonly unprovenRelays = new Set<serverTypes.AcpUnprovenRelayOwner>()
  private closed = false
  readonly kept: AcpKeptServers

  constructor(private readonly config: AcpSharedServerPoolConfig = {}) {
    this.kept = new AcpKeptServers({
      isClosed: () => this.closed,
      register: (s) => void (!this.servers.has(s.spec.key) && this.servers.set(s.spec.key, s)),
      remove: (server) => this.remove(server),
      stopServer: (server) => this.stopServer(server),
      poolConfig: this.config,
      serverHooks: this.serverHooks()
    })
    this.retireUnsubscribers.add(onProviderRelayQuit(() => this.kept.settleQuitAll(this.tracked())))
  }

  private serverHooks() {
    return {
      onFreed: (s: AcpSharedServer) => this.onServerFreed(s),
      onRetired: (s: AcpSharedServer, m: serverTypes.AcpSharedServerRetireMode) =>
        this.kept.onServerRetired(s, m, this.guard),
      onStopping: (s: AcpSharedServer, d: Promise<boolean>) => (
        this.remove(s),
        this.guard.trackStopping(s, d)
      )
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
        const spec = await this.specResolver.resolve(input.signal, (signal) =>
          serverKey.resolveSharedServerOpenSpec(input, loginRevision, currentAccountKey, signal)
        )
        this.assertOpen(input)
        if (isRelayOwnershipEnabled(this.config.relayOwnership) && !this.config.spawnProcess) {
          const isCurrent = () =>
            !this.closed && !open.retired && readLoginRevision() === spec.loginRevision
          const kept = await this.kept.resolveForOpen(
            spec,
            input,
            () => this.assertOpen(input),
            isCurrent
          )
          if (kept?.kind === 'stale') {
            needsRefresh = true
            continue
          }
          if (kept?.kind === 'kept') {
            return this.attachForChat(kept.server, input, { ...kept, restored: true })
          }
        }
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
            register: (s) => (this.servers.set(spec.key, s), this.kept.noteAttached(s)),
            onUnproven: (managed) => this.trackUnproven(managed),
            ...this.serverHooks()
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
          if (isRelayOwnershipEnabled(this.config.relayOwnership)) {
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
    this.tracked().forEach((server) => predicate(server.spec) && server.drain(true))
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
      this.specResolver.closeAll(),
      ...[...this.starting.values()].map((entry) => entry.promise),
      ...this.retiredStarts
    ])
    return this.kept.closeAllServers(this.tracked(), this.unprovenRelays, (s) =>
      this.guard.clearExited(s)
    )
  }

  private tracked = (): Set<AcpSharedServer> =>
    new Set([...this.servers.values(), ...this.guard.allGuarded(), ...this.kept.allServers()])

  private trackUnproven(owner: serverTypes.AcpUnprovenRelayOwner): void {
    this.unprovenRelays.add(owner)
    owner.onExit(() => this.unprovenRelays.delete(owner))
  }

  private evictStart(key: string, entry: PendingStart): void {
    if (isRelayOwnershipEnabled(this.config.relayOwnership)) {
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
    kept?: { keptSession: AcpKeptSession; workload: string; restored: boolean }
  ): AcpSharedServerLease {
    this.idleTimers.cancel(server)
    return attachSharedServerLease(server, input, kept)
  }

  private onServerFreed(server: AcpSharedServer): void {
    if (server.exited) {
      this.remove(server)
      this.kept.forget(server)
      this.guard.clearExited(server)
      return
    }
    this.kept.onServerFreed(server, this.closed, (fn) =>
      this.idleTimers.schedule(server, this.config.idleStopMs ?? DEFAULT_IDLE_STOP_MS, fn)
    )
  }

  private stopServer(server: AcpSharedServer): void {
    this.remove(server)
    this.kept.forget(server)
    void server.close().catch(() => false)
  }

  private remove(server: AcpSharedServer): void {
    this.idleTimers.cancel(server)
    if (this.servers.get(server.spec.key) === server) {
      this.servers.delete(server.spec.key)
    }
  }
}
