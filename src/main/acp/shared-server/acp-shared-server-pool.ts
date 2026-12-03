// Pools shared ACP servers by deterministic launch key so concurrent chats and workers multiplex
// onto one server process per account/launch config instead of running crash-recovery on each other.
import { createHash } from 'node:crypto'
import { lstat, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { unixSocketPathFits } from '../../../shared/network/unix-socket-path-limit'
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
import { acpSharedServerSpec } from './acp-shared-server-key'
import { AcpSharedServer } from './acp-shared-server'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import type { SpawnAcpSharedServerProcess } from './acp-shared-server-types'

const DEFAULT_IDLE_STOP_MS = 60_000
const SOCKET_UNDER_RUN_FOLDER = `/run-XXXXXX/${'x'.repeat(56)}`

async function resolveAsyncTempRoot(dataRoot: string): Promise<string> {
  const uid = process.getuid?.()
  const os = process.platform === 'darwin' ? 'darwin' : 'linux'
  if (uid === undefined || unixSocketPathFits(dataRoot + SOCKET_UNDER_RUN_FOLDER, os)) {
    return dataRoot
  }
  const owner = `/tmp/oacp-${uid}`
  try {
    await mkdir(owner, { recursive: true, mode: 0o700 })
    const info = await lstat(owner)
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== uid) {
      return dataRoot
    }
    return join(owner, createHash('sha256').update(dataRoot).digest('hex').slice(0, 8))
  } catch {
    return dataRoot
  }
}

export type AcpSharedServerOpenInput = {
  launch: ProviderProcessLaunch
  options: AcpAgentConnectionOptions
  version?: string
  accountKey?: string
  authSignature?: string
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
  private readonly stopping = new Set<AcpSharedServer>()

  constructor(
    private readonly config: {
      idleStopMs?: number
      spawnProcess?: SpawnAcpSharedServerProcess
    } = {}
  ) {}

  async open(input: AcpSharedServerOpenInput): Promise<AcpSharedServerLease> {
    const spec = await acpSharedServerSpec({
      launch: input.launch,
      version: input.version,
      accountKey: input.accountKey,
      authSignature: input.authSignature,
      resolveCwd: input.resolveCwd
    })
    input.closedBeforeSpawn?.()
    const existing = this.servers.get(spec.key)
    if (existing && !existing.closed) {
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
    input.closedBeforeSpawn?.()
    if (server.closed && joinedExistingStart) {
      return this.open(input)
    }
    this.cancelIdleStop(server)
    return server.attachLease(input.options)
  }

  /** Stops all active and idle shared servers (used on adapter shutdown / host quit). */
  async closeAll(): Promise<boolean> {
    await Promise.allSettled(this.starting.values())
    const all = new Set([...this.servers.values(), ...this.stopping])
    for (const server of all) {
      this.cancelIdleStop(server)
      this.servers.delete(server.spec.key)
    }
    const results = await Promise.allSettled([...all].map((server) => server.close()))
    return results.every((result) => result.status === 'fulfilled' && result.value === true)
  }

  private async startServer(
    spec: Awaited<ReturnType<typeof acpSharedServerSpec>>,
    input: AcpSharedServerOpenInput
  ): Promise<AcpSharedServer> {
    let cleanupTemp: (() => Promise<void>) | undefined
    let serverLaunch = spec.launch
    if (input.privateTempDirectory && !this.config.spawnProcess) {
      const root = await resolveAsyncTempRoot(join(input.dataDirectory, 'acp-temp', input.agent))
      const folder = await acpRunFolder(root, input.logger)
      cleanupTemp = folder.remove
      serverLaunch = {
        ...spec.launch,
        env: { ...spec.launch.env, TMPDIR: folder.path, TEMP: folder.path, TMP: folder.path }
      }
    }
    try {
      input.closedBeforeSpawn?.()
      const server = new AcpSharedServer(
        { key: spec.key, launch: serverLaunch },
        {
          clientInfo: input.clientInfo,
          clientCapabilities: input.clientCapabilities,
          onFreed: (ended) => this.onServerFreed(ended),
          onDiagnostic: input.options.onDiagnostic,
          spawnProcess: this.config.spawnProcess,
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

  private onServerFreed(server: AcpSharedServer): void {
    if (server.exited || server.closed) {
      this.remove(server)
      this.stopping.delete(server)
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
    this.stopping.add(server)
    void server
      .close()
      .catch(() => false)
      .finally(() => {
        this.stopping.delete(server)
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
