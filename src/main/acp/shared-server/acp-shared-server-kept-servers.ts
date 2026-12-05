import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  providerRelayQuitting,
  type KeptProviderRelay
} from '../../provider-relay/app-provider-relays'
import {
  forgetListedProviderRelayChat,
  noteProviderRelayReattachedFromLastRun
} from '../../provider-relay/provider-relay-launch-inventory'
import {
  pooledRelayRunOf,
  type PooledRelayRun
} from '../../provider-relay/provider-relay-pooled-runs'
import { PooledRelayServers } from '../../provider-relay/provider-relay-pooled-servers'
import { takeAcpKeptVersionSkip } from '../launch/acp-launch-version'
import type { AcpKeptSession } from '../process/acp-kept-session'
import type { AcpSharedServer } from './acp-shared-server'
import type { AcpSharedServerSpec } from './acp-shared-server-key'
import { reattachKeptSharedServer, type AcpSharedServerPoolConfig } from './acp-shared-server-start'
import type {
  AcpSharedServerConfig,
  AcpSharedServerOpenInput,
  AcpUnprovenRelayOwner
} from './acp-shared-server-types'

type ReattachTarget = {
  spec: AcpSharedServerSpec
  input: AcpSharedServerOpenInput
  registerInPool?: boolean
}
type KeptHost = {
  isClosed: () => boolean
  register: (server: AcpSharedServer) => void
  remove: (server: AcpSharedServer) => void
  stopServer: (server: AcpSharedServer) => void
  poolConfig: AcpSharedServerPoolConfig
  serverHooks: Pick<AcpSharedServerConfig, 'onFreed' | 'onRetired' | 'onStopping'>
}
type DeleteOnly = { users: number; settling: boolean; settled: PromiseWithResolvers<void> }
type StopKeptInput = {
  sessionId: string
  run: PooledRelayRun
  providerSessionId?: string
  dataDirectory: string
}
export type ResolvedKeptOpen =
  | { kind: 'kept'; server: AcpSharedServer; keptSession: AcpKeptSession; workload: string }
  | { kind: 'stale' }

export class AcpKeptServers {
  private readonly servers: PooledRelayServers<AcpSharedServer, ReattachTarget>
  private readonly deleteOnly = new Map<AcpSharedServer, DeleteOnly>()

  constructor(private readonly host: KeptHost) {
    this.servers = new PooledRelayServers({
      reattach: (target, relay, run) => this.reattach(target, relay, run)
    })
  }

  noteAttached = (server: AcpSharedServer): void =>
    this.servers.noteAttached(server.relayId, server)
  forget = (server: AcpSharedServer): void => this.servers.forget(server)
  holds = (sessionId: string, relayId: string): boolean => this.servers.holds(sessionId, relayId)
  allServers = (): Iterable<AcpSharedServer> => this.servers.allServers()

  settleQuitAll = (servers: Iterable<AcpSharedServer>): void =>
    void [...servers].forEach((server) => server.keep?.settleQuit())

  async closeAllServers(
    all: Set<AcpSharedServer>,
    unprovenRelays: Set<AcpUnprovenRelayOwner>,
    clearExited: (server: AcpSharedServer) => void
  ): Promise<boolean> {
    all.forEach((server) => this.host.remove(server))
    const quitting = providerRelayQuitting()
    const results = await Promise.allSettled([
      ...[...all].map((s) =>
        quitting && s.keep ? (s.keep.settleQuit(), Promise.resolve(true)) : s.close()
      ),
      ...[...unprovenRelays].map((owner) => owner.close())
    ])
    all.forEach((server) => server.exited && clearExited(server))
    return results.every((result) => result.status === 'fulfilled' && result.value === true)
  }

  stopOrHandBack = (server: AcpSharedServer): void =>
    server.keep?.keepsUnopenedWork()
      ? void this.retireRelayed(server)
      : this.host.stopServer(server)

  onServerRetired(
    server: AcpSharedServer,
    mode: 'guard' | 'drain',
    guard: { markDraining(s: AcpSharedServer): void; markRetired(s: AcpSharedServer): void }
  ): void {
    this.host.remove(server)
    if (server.exited) {
      return
    }
    if (mode === 'drain' && server.hasActiveLeases) {
      guard.markDraining(server)
      return
    }
    guard.markRetired(server)
    if (!server.hasActiveLeases) {
      this.stopOrHandBack(server)
    }
  }

  onServerFreed(
    server: AcpSharedServer,
    poolClosed: boolean,
    scheduleIdle: (fn: () => void) => void
  ): void {
    server.keep?.settleQuit()
    if (providerRelayQuitting() || server.hasActiveLeases) {
      return
    }
    if (server.retired || server.closed || poolClosed) {
      this.stopOrHandBack(server)
      return
    }
    scheduleIdle(() => !providerRelayQuitting() && this.stopOrHandBack(server))
  }

  private async retireRelayed(server: AcpSharedServer): Promise<void> {
    const keep = server.keep!
    if (keep.toDaemon || keep.isHandedOff) {
      return
    }
    const open = await keep.fencedOpenWork()
    if (keep.toDaemon || keep.isHandedOff) {
      return
    }
    if (server.hasActiveLeases || providerRelayQuitting() || server.exited) {
      keep.unfence()
      return
    }
    this.host.remove(server)
    const hand = () => (server.keep ? server.keep.handToDaemon(open) : Promise.resolve(false))
    const handed = await this.servers.handBack(server.relayId, server, hand)
    if (!handed && !server.exited) {
      this.host.stopServer(server)
    }
  }

  async resolveForOpen(
    spec: AcpSharedServerSpec,
    input: AcpSharedServerOpenInput,
    assertOpen: () => void,
    isCurrent: () => boolean
  ): Promise<ResolvedKeptOpen | null> {
    const sessionId = input.sessionId
    if (!sessionId) {
      return null
    }
    const gone = input.kept === 'only' || takeAcpKeptVersionSkip(sessionId)
    const run = pooledRelayRunOf(sessionId)
    let server: AcpSharedServer | null = null
    while (run) {
      server = await this.servers.serverFor(sessionId, run, { spec, input })
      const temp = server ? this.deleteOnly.get(server) : undefined
      if (!temp) {
        break
      }
      await temp.settled.promise
      await this.servers.awaitHandBack(run.relayId)
      server = null
    }
    if (!server || !run) {
      if (gone) {
        throw new AgentSessionPreSpawnError(new Error('agent_kept_running_gone'))
      }
      return null
    }
    try {
      assertOpen()
    } catch (error) {
      this.freeIfIdle(server)
      throw error
    }
    if (server.retired || server.closed || !isCurrent()) {
      if (!server.retired && !server.closed) {
        server.drain()
      }
      if (server.keep?.reattached) {
        await this.disposeUnclaimed(server, sessionId, run.workload, input.resumeSessionId)
      }
      this.freeIfIdle(server)
      return { kind: 'stale' }
    }
    if (!server.keep?.reattached) {
      return null
    }
    const keptSession = input.resumeSessionId
      ? server.keep.claimSession(input.resumeSessionId)
      : null
    if (!keptSession) {
      await this.disposeUnclaimed(server, sessionId, run.workload, input.resumeSessionId)
      this.freeIfIdle(server)
      throw new AgentSessionPreSpawnError(new Error('agent_kept_running_unrestorable'))
    }
    if (input.keptStale?.(server.keep.launchNote)) {
      keptSession.markFreshOwed()
    }
    forgetListedProviderRelayChat(sessionId)
    noteProviderRelayReattachedFromLastRun(sessionId)
    return { kind: 'kept', server, keptSession, workload: run.workload }
  }

  /** Closes an unopened kept chat's session on its shared server before chat deletion commits. */
  async stopKeptChat(input: StopKeptInput): Promise<boolean> {
    const { dataDirectory } = input
    const empty = { command: '', args: [], cwd: '' }
    const target: ReattachTarget = {
      spec: { key: input.run.relayId, launch: empty },
      input: { agent: 'antigravity', dataDirectory, launch: empty, options: {} },
      registerInPool: false
    }
    let server: AcpSharedServer | null = null
    let temp: DeleteOnly | undefined
    while (true) {
      try {
        server = await this.servers.serverFor(input.sessionId, input.run, target)
      } catch {
        return false
      }
      if (!server) {
        return (forgetListedProviderRelayChat(input.sessionId), true)
      }
      temp = this.deleteOnly.get(server)
      if (!temp?.settling) {
        break
      }
      await temp.settled.promise
      await this.servers.awaitHandBack(input.run.relayId)
    }
    if (temp) {
      temp.users += 1
    }
    try {
      const disposed = await this.disposeUnclaimed(
        server,
        input.sessionId,
        input.run.workload,
        input.providerSessionId
      )
      if (!temp) {
        this.freeIfIdle(server)
      }
      return disposed
    } finally {
      if (temp && --temp.users === 0) {
        await this.finishDeleteOnly(server, temp)
      }
    }
  }

  private async finishDeleteOnly(server: AcpSharedServer, temp: DeleteOnly): Promise<void> {
    temp.settling = true
    try {
      if (!server.hasActiveLeases) {
        if (server.keep?.keepsUnopenedWork()) {
          await this.retireRelayed(server)
        } else {
          this.servers.forget(server)
          this.host.stopServer(server)
        }
      }
    } finally {
      this.deleteOnly.delete(server)
      temp.settled.resolve()
    }
  }

  private async disposeUnclaimed(
    server: AcpSharedServer,
    sessionId: string,
    workload: string,
    providerSessionId?: string
  ): Promise<boolean> {
    const closed =
      providerSessionId && server.keep ? await server.keep.loseSession(providerSessionId) : true
    if (closed) {
      server.keep?.partEnded(sessionId, workload)
      forgetListedProviderRelayChat(sessionId)
    }
    return closed
  }

  private freeIfIdle = (server: AcpSharedServer): void =>
    void (!server.hasActiveLeases && this.host.serverHooks.onFreed(server))

  private async reattach(
    target: ReattachTarget,
    relay: KeptProviderRelay,
    run: PooledRelayRun
  ): Promise<AcpSharedServer> {
    const server = await reattachKeptSharedServer(target, relay, run, this.host)
    if (target.registerInPool === false) {
      const entry: DeleteOnly = { users: 0, settling: false, settled: Promise.withResolvers() }
      this.deleteOnly.set(server, entry)
      void server.ready.catch(() => {
        if (this.deleteOnly.get(server) === entry && entry.users === 0 && !entry.settling) {
          this.deleteOnly.delete(server)
          this.servers.forget(server)
          entry.settled.resolve()
        }
      })
    }
    return server
  }
}
