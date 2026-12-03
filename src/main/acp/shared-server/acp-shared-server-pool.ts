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
  closeAdapterWithSharedServers,
  resolveSharedServerTempRoot
} from './acp-shared-server-process'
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
  private readonly starting = new Map<string, Promise<AcpSharedServer>>()
  private readonly idleTimers = new Map<AcpSharedServer, ReturnType<typeof setTimeout>>()
  private readonly retired = new Set<AcpSharedServer>()
  private readonly stopping = new Map<AcpSharedServer, Promise<boolean>>()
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
    this.assertOpen(input.closedBeforeSpawn)
    const spec = await acpSharedServerSpec({
      launch: input.launch,
      prefixArgs: input.prefixArgs,
      stripArgs: input.stripArgs,
      version: input.version,
      accountKey: input.accountKey,
      authSignature: input.authSignature,
      sharedToolProvider: input.sharedToolProvider,
      resolveCwd: input.resolveCwd
    })
    for (;;) {
      this.assertOpen(input.closedBeforeSpawn)
      await this.awaitGuardedForKey(spec.key, input.closedBeforeSpawn)
      this.assertOpen(input.closedBeforeSpawn)
      // Re-check synchronously after awaits so a concurrent retirement cannot overlap a new spawn.
      if (this.hasLiveGuardedForKey(spec.key)) {
        continue
      }
      const existing = this.servers.get(spec.key)
      if (existing && !existing.closed && !existing.retired) {
        this.cancelIdleStop(existing)
        return existing.attachLease(input.options)
      }
      let start = this.starting.get(spec.key)
      const joinedExistingStart = start !== undefined
      if (!start) {
        start = this.startServer(spec, input).finally(() => {
          if (this.starting.get(spec.key) === start) {
            this.starting.delete(spec.key)
          }
        })
        this.starting.set(spec.key, start)
      }
      const server = await start
      try {
        this.assertOpen(input.closedBeforeSpawn)
      } catch (error) {
        this.onServerFreed(server)
        throw error
      }
      if (
        ((server.closed || server.retired) && joinedExistingStart) ||
        this.hasLiveGuardedForKey(spec.key)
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
    await Promise.allSettled(this.starting.values())
    const all = new Set([...this.servers.values(), ...this.retired, ...this.stopping.keys()])
    for (const server of all) {
      this.cancelIdleStop(server)
      this.servers.delete(server.spec.key)
    }
    const results = await Promise.allSettled([...all].map((server) => server.close()))
    for (const server of all) {
      if (server.exited) {
        this.retired.delete(server)
        this.stopping.delete(server)
      }
    }
    return results.every((result) => result.status === 'fulfilled' && result.value === true)
  }

  private assertOpen(closedBeforeSpawn?: () => void): void {
    if (this.closed) {
      throw new AcpConnectionClosedError('ACP shared server pool is closed')
    }
    closedBeforeSpawn?.()
  }

  private hasLiveGuardedForKey(key: string): boolean {
    return (
      [...this.stopping.keys()].some((s) => s.spec.key === key && !s.exited) ||
      [...this.retired].some((s) => s.spec.key === key && !s.exited)
    )
  }

  private async awaitGuardedForKey(key: string, closedBeforeSpawn?: () => void): Promise<void> {
    for (;;) {
      const stoppingForKey = [...this.stopping.entries()].filter(
        ([server]) => server.spec.key === key && !server.exited
      )
      if (stoppingForKey.length > 0) {
        for (const [server, done] of stoppingForKey) {
          await done.catch(() => false)
          this.assertOpen(closedBeforeSpawn)
          if (!server.exited) {
            const retried = await server.close().catch(() => false)
            if (!retried && !server.exited) {
              throw new Error(
                `previous shared ACP server for ${server.spec.launch.command} did not exit`
              )
            }
          }
          this.stopping.delete(server)
          this.retired.delete(server)
        }
        continue
      }
      const retiredForKey = [...this.retired].filter(
        (server) => server.spec.key === key && !server.exited
      )
      if (retiredForKey.length === 0) {
        return
      }
      for (const server of retiredForKey) {
        await (server.leases.size === 0
          ? server.close().catch(() => false)
          : new Promise<void>((resolve) => server.onExit(resolve)))
        this.assertOpen(closedBeforeSpawn)
        if (!server.exited) {
          throw new Error(
            `previous retired ACP server for ${server.spec.launch.command} did not exit`
          )
        }
        this.retired.delete(server)
        this.stopping.delete(server)
      }
    }
  }

  private async startServer(
    spec: Awaited<ReturnType<typeof acpSharedServerSpec>>,
    input: AcpSharedServerOpenInput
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
      this.assertOpen(input.closedBeforeSpawn)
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
    if (!server.exited) {
      this.retired.add(server)
    }
  }

  private onServerFreed(server: AcpSharedServer): void {
    if (server.exited) {
      this.remove(server)
      this.retired.delete(server)
      this.stopping.delete(server)
      return
    }
    if (server.leases.size > 0) {
      return
    }
    if (server.retired || server.closed || this.closed) {
      this.stopServer(server)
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
    this.onServerRetired(server)
    const settled = done.catch(() => false)
    this.stopping.set(server, settled)
    void settled.then((exited) => {
      if ((exited || server.exited) && this.stopping.get(server) === settled) {
        this.stopping.delete(server)
        this.retired.delete(server)
      }
    })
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
