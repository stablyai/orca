// Pools shared ACP servers by deterministic launch key so concurrent chats and workers multiplex
// onto one server process per account/launch config instead of running crash-recovery on each other.
import { join } from 'node:path'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import type { ClientCapabilities, Implementation } from '../generated/acp-protocol.generated'
import type { AcpLaunchGate } from '../launch/acp-launch-gate'
import { acpRunFolder } from '../launch/acp-private-temp'
import {
  createAcpAgentConnection,
  type AcpAgentConnectionOptions
} from '../process/acp-agent-connection'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import { acpSharedServerSpec } from './acp-shared-server-key'
import { AcpSharedServer } from './acp-shared-server'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import {
  awaitWithAbort,
  closeAdapterWithSharedServers,
  resolveSharedServerTempRoot
} from './acp-shared-server-process'
import { AcpSharedServerRetirementGuard } from './acp-shared-server-retirement-guard'
import type { SpawnAcpSharedServerProcess } from './acp-shared-server-types'

export { closeAdapterWithSharedServers }

const DEFAULT_IDLE_STOP_MS = 60_000

export type AcpSharedServerOpenInput = {
  launch: ProviderProcessLaunch
  prefixArgs?: readonly string[]
  stripArgs?: readonly string[]
  options: AcpAgentConnectionOptions
  version?: string
  accountKey?: string
  authSignature?: string
  sharedToolProvider?: string
  privateTempDirectory?: boolean
  agent: string
  dataDirectory: string
  launchGate?: AcpLaunchGate
  clientInfo?: Implementation
  clientCapabilities?: ClientCapabilities
  signal?: AbortSignal
  closedBeforeSpawn?: () => void
  resolveCwd?: (input: {
    cwd: string
    env: Readonly<Record<string, string | undefined>>
  }) => Promise<string> | string
  logger?: StructuredAgentSessionLogger
  onServerSpawned?: (server: AcpSharedServer) => void
}

export class AcpSharedServerPool {
  private readonly servers = new Map<string, AcpSharedServer>()
  private readonly starting = new Map<
    string,
    { promise: Promise<AcpSharedServer>; state: { waiters: number } }
  >()
  private readonly idleTimers = new Map<AcpSharedServer, ReturnType<typeof setTimeout>>()
  private readonly guard = new AcpSharedServerRetirementGuard()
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
    for (;;) {
      this.assertOpen(input.closedBeforeSpawn, input.signal)
      const spec = await awaitWithAbort(
        acpSharedServerSpec({
          launch: input.launch,
          prefixArgs: input.prefixArgs,
          stripArgs: input.stripArgs,
          version: input.version,
          accountKey: input.accountKey,
          authSignature: input.authSignature,
          sharedToolProvider: input.sharedToolProvider,
          resolveCwd: input.resolveCwd
        }),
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
      // Always recompute spec (including binaryGeneration) after waiting on a retired/stopping server.
      if (waited || this.guard.hasLiveForKey(spec.key)) {
        continue
      }
      const existing = this.servers.get(spec.key)
      if (existing && !existing.closed && !existing.retired) {
        this.cancelIdleStop(existing)
        return existing.attachLease(input.options)
      }
      let entry = this.starting.get(spec.key)
      const joinedExistingStart = entry !== undefined
      if (entry) {
        entry.state.waiters += 1
      } else {
        const state = { waiters: 1 }
        const promise = this.startServer(spec, input, state).finally(() => {
          if (this.starting.get(spec.key)?.promise === promise) {
            this.starting.delete(spec.key)
          }
        })
        entry = { promise, state }
        this.starting.set(spec.key, entry)
      }
      let server: AcpSharedServer
      try {
        server = await awaitWithAbort(entry.promise, input.signal)
      } catch (error) {
        // Arm idle/retirement cleanup if this opener aborted before startServer settled.
        void entry.promise.then(
          (spawned) => this.onServerFreed(spawned),
          () => undefined
        )
        throw error
      } finally {
        entry.state.waiters -= 1
        // Evict an abandoned start synchronously before cleanupTemp awaits so new callers start fresh.
        if (entry.state.waiters <= 0 && this.starting.get(spec.key) === entry) {
          this.starting.delete(spec.key)
        }
      }
      try {
        this.assertOpen(input.closedBeforeSpawn, input.signal)
      } catch (error) {
        this.onServerFreed(server)
        throw error
      }
      if (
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

  /** Stops all active, idle, retired, and still-stopping shared servers on adapter shutdown. */
  async closeAll(): Promise<boolean> {
    this.closed = true
    this.guard.wakeAll()
    await Promise.allSettled([...this.starting.values()].map((entry) => entry.promise))
    const all = new Set([...this.servers.values(), ...this.guard.allGuarded()])
    for (const server of all) {
      this.cancelIdleStop(server)
      this.servers.delete(server.spec.key)
    }
    const results = await Promise.allSettled([...all].map((server) => server.close()))
    for (const server of all) {
      if (server.exited) {
        this.guard.clearExited(server)
      }
    }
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
    spec: Awaited<ReturnType<typeof acpSharedServerSpec>>,
    input: AcpSharedServerOpenInput,
    state: { waiters: number }
  ): Promise<AcpSharedServer> {
    let cleanupTemp: (() => Promise<void>) | undefined
    let serverLaunch = spec.launch
    if (input.privateTempDirectory && !this.config.spawnProcess) {
      const root = await resolveSharedServerTempRoot(
        join(input.dataDirectory, 'acp-temp', input.agent)
      )
      const folder = await acpRunFolder(root, input.logger)
      cleanupTemp = folder.remove
      serverLaunch = {
        ...spec.launch,
        env: { ...spec.launch.env, TMPDIR: folder.path, TEMP: folder.path, TMP: folder.path }
      }
    }
    try {
      // Never couple a shared start to caller #1's AbortSignal; only abort if the pool closed or every waiter left.
      if (this.closed) {
        throw new AcpConnectionClosedError('ACP shared server pool is closed')
      }
      if (state.waiters <= 0) {
        throw new AcpConnectionClosedError('ACP shared server open aborted')
      }
      const server = new AcpSharedServer(
        { key: spec.key, launch: serverLaunch },
        {
          clientInfo: input.clientInfo,
          clientCapabilities: input.clientCapabilities,
          onFreed: (ended) => this.onServerFreed(ended),
          onRetired: (retired) => this.onServerRetired(retired),
          onStopping: (stopping, done) => this.trackStopping(stopping, done),
          onDiagnostic: input.options.onDiagnostic,
          spawnProcess: this.config.spawnProcess,
          handshakeTimeoutMs: this.config.handshakeTimeoutMs,
          sessionCloseTimeoutMs: this.config.sessionCloseTimeoutMs,
          cleanupTemp
        }
      )
      this.servers.set(spec.key, server)
      input.launchGate?.retain(server)
      input.onServerSpawned?.(server)
      return server
    } catch (error) {
      await cleanupTemp?.().catch(() => undefined)
      throw error
    }
  }

  private onServerRetired(server: AcpSharedServer): void {
    this.remove(server)
    this.guard.markRetired(server)
    if (!server.exited && !server.hasActiveLeases) {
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
    if (server.leases.size > 0) {
      return
    }
    if (!this.idleTimers.has(server)) {
      const delay = this.config.idleStopMs ?? DEFAULT_IDLE_STOP_MS
      const timer = setTimeout(() => {
        this.idleTimers.delete(server)
        if (server.leases.size === 0 && !server.exited) {
          this.stopServer(server)
        }
      }, delay)
      timer.unref?.()
      this.idleTimers.set(server, timer)
    }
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
    const timer = this.idleTimers.get(server)
    if (timer) {
      clearTimeout(timer)
      this.idleTimers.delete(server)
    }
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
  return (
    deps.sharedServerPool ??
    (deps.spec.sharedServer && deps.connect === createAcpAgentConnection
      ? new AcpSharedServerPool()
      : undefined)
  )
}
