// Pools shared ACP servers by deterministic launch key so concurrent chats and workers multiplex
// onto one server process per account/launch config instead of running crash-recovery on each other.
import { createAcpAgentConnection } from '../process/acp-agent-connection'
import type { AcpSharedServerRetireScope } from '../launch/acp-launch-contract'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import * as serverKey from './acp-shared-server-key'
import type { AcpSharedServer } from './acp-shared-server'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import { closeAdapterWithSharedServers } from './acp-shared-server-process'
import {
  closeAllSharedPoolServers,
  evictSharedPoolStart,
  handleSharedServerFreed,
  handleSharedServerRetired,
  joinOrStartSharedServer,
  resolveNextPoolOpenIdentity,
  retireMatchingSharedPoolServers,
  type SharedStartEntry
} from './acp-shared-server-open-coordination'
import {
  antigravityRelayOwnershipEnabled,
  attachSharedServerLease,
  checkSharedRelayFrontPin,
  startAcpSharedServer,
  type AcpSharedServerPoolConfig
} from './acp-shared-server-start'
import { AcpSharedServerRetirementGuard } from './acp-shared-server-retirement-guard'
import { SharedServerSpecResolver } from './acp-shared-server-temp'
import type * as serverTypes from './acp-shared-server-types'

export type AcpSharedServerOpenInput = serverTypes.AcpSharedServerOpenInput
export { closeAdapterWithSharedServers }

const DEFAULT_IDLE_STOP_MS = 60_000

type PendingStart = SharedStartEntry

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

  constructor(private readonly config: AcpSharedServerPoolConfig = {}) {}

  async open(input: AcpSharedServerOpenInput): Promise<AcpSharedServerLease> {
    this.assertOpen(input)
    checkSharedRelayFrontPin(this.config.relayOwnership, input)
    const readLoginRevision = (): number | undefined =>
      typeof input.loginRevision === 'function' ? input.loginRevision() : input.loginRevision
    let currentAccountKey = input.accountKey
    let currentLaunch = input.launch
    let currentCredentialStoreKey = input.credentialStoreKey
    let currentIsolatedProfile = serverKey.isLaunchIsolatedProfile(
      currentLaunch,
      input.isolatedProfile
    )
    const open = this.guard.beginOpen(
      currentAccountKey,
      readLoginRevision() !== undefined,
      currentIsolatedProfile
    )
    let needsRefresh = false
    try {
      for (;;) {
        if (needsRefresh) {
          needsRefresh = false
          const refreshed = await resolveNextPoolOpenIdentity(
            this.guard,
            open,
            input,
            {
              accountKey: currentAccountKey,
              launch: currentLaunch,
              credentialStoreKey: currentCredentialStoreKey,
              isolatedProfile: currentIsolatedProfile
            },
            readLoginRevision,
            () => this.assertOpen(input)
          )
          currentAccountKey = refreshed.accountKey
          currentLaunch = refreshed.launch
          currentCredentialStoreKey = refreshed.credentialStoreKey
          currentIsolatedProfile = refreshed.isolatedProfile
        } else {
          this.guard.resetOpen(
            open,
            currentAccountKey,
            readLoginRevision() !== undefined,
            false,
            currentIsolatedProfile
          )
        }
        const currentInput: AcpSharedServerOpenInput = {
          ...input,
          launch: currentLaunch,
          credentialStoreKey: currentCredentialStoreKey,
          isolatedProfile: currentIsolatedProfile
        }
        const loginRevision = readLoginRevision()
        this.guard.setOpenIdentity(
          open,
          currentAccountKey,
          loginRevision !== undefined,
          currentIsolatedProfile
        )
        const spec = await this.specResolver.resolve(input.signal, (signal) =>
          serverKey.resolveSharedServerOpenSpec(
            currentInput,
            loginRevision,
            currentAccountKey,
            signal
          )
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
        const existing = this.servers.get(spec.key)
        if (existing && !existing.closed && !existing.retired) {
          if (readLoginRevision() !== spec.loginRevision) {
            existing.drain()
            continue
          }
          return this.attachForChat(existing, input)
        }
        const { server, entry, joinedExistingStart } = await joinOrStartSharedServer(
          this.starting,
          spec,
          input,
          this.config.relayOwnership,
          (state) =>
            startAcpSharedServer(spec, currentInput, this.config, state, {
              isClosed: () => this.closed,
              register: (s) => this.servers.set(spec.key, s),
              onUnproven: (managed) => this.trackUnproven(managed),
              onFreed: (s) => this.onServerFreed(s),
              onRetired: (s, mode) => this.onServerRetired(s, mode),
              onStopping: (s, done) => {
                this.remove(s)
                this.guard.trackStopping(s, done)
              }
            }),
          (key, pending) => this.leaveStart(key, pending),
          (s) => this.onServerFreed(s)
        )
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
    retireMatchingSharedPoolServers(
      this.servers,
      this.starting,
      predicate,
      (key, entry) => this.evictStart(key, entry),
      (pred) => this.guard.drainMatching(pred)
    )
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
    return closeAllSharedPoolServers(
      this.specResolver,
      this.starting,
      this.retiredStarts,
      this.servers,
      () => this.guard.allGuarded(),
      this.unprovenRelays,
      (s) => this.remove(s),
      (s) => this.guard.clearExited(s)
    )
  }

  private trackUnproven(owner: serverTypes.AcpUnprovenRelayOwner): void {
    this.unprovenRelays.add(owner)
    owner.onExit(() => this.unprovenRelays.delete(owner))
  }

  private evictStart(key: string, entry: PendingStart): void {
    evictSharedPoolStart(this.config.relayOwnership, this.starting, this.retiredStarts, key, entry)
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
    input: AcpSharedServerOpenInput
  ): AcpSharedServerLease {
    this.idleTimers.cancel(server)
    return attachSharedServerLease(server, input)
  }

  private onServerRetired(
    server: AcpSharedServer,
    mode: serverTypes.AcpSharedServerRetireMode
  ): void {
    handleSharedServerRetired(
      server,
      mode,
      (s) => this.remove(s),
      (s) => this.guard.markDraining(s),
      (s) => this.guard.markRetired(s),
      (s) => this.stopServer(s)
    )
  }

  private onServerFreed(server: AcpSharedServer): void {
    handleSharedServerFreed(
      server,
      this.closed,
      (s) => this.remove(s),
      (s) => this.guard.clearExited(s),
      (s) => this.stopServer(s),
      (s) =>
        this.idleTimers.schedule(s, this.config.idleStopMs ?? DEFAULT_IDLE_STOP_MS, () =>
          this.stopServer(s)
        )
    )
  }

  private stopServer(server: AcpSharedServer): void {
    this.remove(server)
    void server.close().catch(() => false)
  }
  private remove(server: AcpSharedServer): void {
    this.idleTimers.cancel(server)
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
