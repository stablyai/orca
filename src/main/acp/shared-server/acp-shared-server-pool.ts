// Pools shared ACP servers by deterministic launch key so concurrent chats and workers multiplex
// onto one server process per account/launch config instead of running crash-recovery on each other.
import { createAcpAgentConnection } from '../process/acp-agent-connection'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import {
  resolveSharedServerOpenSpec,
  withSharedServerTempDirectory,
  type AcpSharedServerSpec
} from './acp-shared-server-key'
import { AcpSharedServer } from './acp-shared-server'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import { awaitWithAbort, closeAdapterWithSharedServers } from './acp-shared-server-process'
import { AcpSharedServerRetirementGuard } from './acp-shared-server-retirement-guard'
import type {
  AcpSharedServerOpenInput,
  AcpSharedServerRetireMode,
  SpawnAcpSharedServerProcess
} from './acp-shared-server-types'

export { closeAdapterWithSharedServers, type AcpSharedServerOpenInput }

const DEFAULT_IDLE_STOP_MS = 60_000

export class AcpSharedServerPool {
  private readonly servers = new Map<string, AcpSharedServer>()
  private readonly starting = new Map<
    string,
    {
      promise: Promise<AcpSharedServer | null>
      spec: AcpSharedServerSpec
      state: { waiters: number; retired: boolean }
    }
  >()
  private readonly idleTimers = new Map<AcpSharedServer, ReturnType<typeof setTimeout>>()
  private readonly guard = new AcpSharedServerRetirementGuard()
  private readonly retireUnsubscribers = new Set<() => void>()
  private retireGeneration = 0
  private closed = false

  constructor(
    private readonly config: {
      idleStopMs?: number
      handshakeTimeoutMs?: number
      sessionCloseTimeoutMs?: number
      spawnProcess?: SpawnAcpSharedServerProcess
    } = {}
  ) {}

  async open(input: AcpSharedServerOpenInput): Promise<AcpSharedServerLease> {
    const readLoginRevision = (): number | undefined =>
      typeof input.loginRevision === 'function' ? input.loginRevision() : input.loginRevision
    for (;;) {
      this.assertOpen(input.closedBeforeSpawn, input.signal)
      const retireGen = this.retireGeneration
      const spec = await awaitWithAbort(
        resolveSharedServerOpenSpec(input, readLoginRevision()),
        input.signal
      )
      this.assertOpen(input.closedBeforeSpawn, input.signal)
      const waited = await this.guard.awaitForKey(
        spec.key,
        () => this.closed,
        () => this.assertOpen(input.closedBeforeSpawn, input.signal),
        input.signal
      )
      this.assertOpen(input.closedBeforeSpawn, input.signal)
      // Recompute spec after retirement waits or a concurrent login invalidation.
      if (
        waited ||
        this.guard.hasLiveForKey(spec.key) ||
        (spec.accountKey !== undefined && this.retireGeneration !== retireGen)
      ) {
        continue
      }
      const existing = this.servers.get(spec.key)
      if (existing && !existing.closed && !existing.retired) {
        if (readLoginRevision() !== spec.loginRevision) {
          existing.drain()
          continue
        }
        this.cancelIdleStop(existing)
        return existing.attachLease(input.options)
      }
      let entry = this.starting.get(spec.key)
      const joinedExistingStart = entry !== undefined
      if (entry) {
        entry.state.waiters += 1
      } else {
        const state = { waiters: 1, retired: false }
        const promise = this.startServer(spec, input, state).finally(() => {
          if (this.starting.get(spec.key)?.promise === promise) {
            this.starting.delete(spec.key)
          }
        })
        entry = { promise, spec, state }
        this.starting.set(spec.key, entry)
      }
      let server: AcpSharedServer | null
      try {
        server = await awaitWithAbort(entry.promise, input.signal)
      } catch (error) {
        void entry.promise.then(
          (s) => s && this.onServerFreed(s),
          () => undefined
        )
        throw error
      } finally {
        entry.state.waiters -= 1
        if (entry.state.waiters <= 0 && this.starting.get(spec.key) === entry) {
          this.starting.delete(spec.key)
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
        (spec.accountKey !== undefined && this.retireGeneration !== retireGen)
      ) {
        server.drain()
        this.onServerFreed(server)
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
      this.cancelIdleStop(server)
      return server.attachLease(input.options)
    }
  }

  /** Drains matching pooled and pending starts: idle roots stop immediately, active siblings finish cleanly. */
  retireMatching(predicate: (spec: AcpSharedServerSpec) => boolean): void {
    this.retireGeneration += 1
    for (const server of Array.from(this.servers.values())) {
      if (predicate(server.spec)) {
        server.drain()
      }
    }
    for (const [key, entry] of Array.from(this.starting.entries())) {
      if (predicate(entry.spec)) {
        entry.state.retired = true
        if (this.starting.get(key) === entry) {
          this.starting.delete(key)
        }
      }
    }
    this.guard.wakeMatching(predicate)
  }

  /** Subscribes this pool to a login-invalidation source, auto-unsubscribed on `closeAll()`. */
  watchRetire(subscribe?: (listener: (scope: 'direct' | 'all') => void) => () => void): void {
    if (!subscribe || this.closed) {
      return
    }
    const matcher = (scope: 'direct' | 'all') => (spec: AcpSharedServerSpec) =>
      scope === 'direct' ? spec.loginRevision !== undefined : spec.accountKey !== undefined
    this.retireUnsubscribers.add(subscribe((scope) => this.retireMatching(matcher(scope))))
  }

  /** Stops all active, idle, draining, retired, and still-stopping shared servers on adapter shutdown. */
  async closeAll(): Promise<boolean> {
    this.closed = true
    this.retireUnsubscribers.forEach((unsub) => unsub())
    this.retireUnsubscribers.clear()
    this.guard.wakeAll()
    await Promise.allSettled([...this.starting.values()].map((entry) => entry.promise))
    const all = new Set([...this.servers.values(), ...this.guard.allGuarded()])
    all.forEach((server) => this.remove(server))
    const results = await Promise.allSettled([...all].map((server) => server.close()))
    all.forEach((server) => server.exited && this.guard.clearExited(server))
    return results.every((result) => result.status === 'fulfilled' && result.value === true)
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

  private async startServer(
    spec: AcpSharedServerSpec,
    input: AcpSharedServerOpenInput,
    state: { waiters: number; retired: boolean }
  ): Promise<AcpSharedServer | null> {
    const temp =
      input.privateTempDirectory && !this.config.spawnProcess
        ? await withSharedServerTempDirectory(
            spec.launch,
            input.dataDirectory,
            input.agent,
            input.logger
          )
        : undefined
    try {
      if (this.closed) {
        throw new AcpConnectionClosedError('ACP shared server pool is closed')
      }
      if (state.waiters <= 0) {
        throw new AcpConnectionClosedError('ACP shared server open aborted')
      }
      if (state.retired) {
        await temp?.cleanupTemp().catch(() => undefined)
        return null
      }
      const server = new AcpSharedServer(
        { ...spec, launch: temp?.launch ?? spec.launch },
        {
          clientInfo: input.clientInfo,
          clientCapabilities: input.clientCapabilities,
          onFreed: (ended) => this.onServerFreed(ended),
          onRetired: (retired, mode) => this.onServerRetired(retired, mode),
          onStopping: (stopping, done) => this.trackStopping(stopping, done),
          onDiagnostic: input.options.onDiagnostic,
          spawnProcess: this.config.spawnProcess,
          handshakeTimeoutMs: this.config.handshakeTimeoutMs,
          sessionCloseTimeoutMs: this.config.sessionCloseTimeoutMs,
          cleanupTemp: temp?.cleanupTemp
        }
      )
      this.servers.set(spec.key, server)
      input.launchGate?.retain(server)
      input.onServerSpawned?.(server)
      return server
    } catch (error) {
      await temp?.cleanupTemp().catch(() => undefined)
      throw error
    }
  }

  private onServerRetired(server: AcpSharedServer, mode: AcpSharedServerRetireMode): void {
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
      ? new AcpSharedServerPool()
      : undefined)
  pool?.watchRetire(deps.spec.launchAccount?.onSharedServersRetire)
  return pool
}
