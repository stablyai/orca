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
  pooledRelayRunGate,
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
export type ResolvedKeptOpen =
  | { kind: 'kept'; server: AcpSharedServer; keptSession: AcpKeptSession; workload: string }
  | { kind: 'stale' }

export class AcpKeptServers {
  private readonly servers: PooledRelayServers<AcpSharedServer, ReattachTarget>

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

  settleQuitAll = (servers: Iterable<AcpSharedServer>): void => {
    for (const server of servers) {
      server.keep?.settleQuit()
    }
  }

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
    if (
      server.hasActiveLeases ||
      providerRelayQuitting() ||
      server.exited ||
      keep.toDaemon ||
      keep.isHandedOff
    ) {
      keep.unfence()
      return
    }
    this.host.remove(server)
    const hand = () => (server.keep ? server.keep.handToDaemon(open) : Promise.resolve(false))
    void this.servers.handBack(server.relayId, server, hand).then((handed) => {
      if (!handed && !server.exited) {
        this.host.stopServer(server)
      }
    })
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
    const server = run ? await this.servers.serverFor(sessionId, run, { spec, input }) : null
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
  async stopKeptChat(input: {
    sessionId: string
    run: PooledRelayRun
    providerSessionId?: string
    dataDirectory: string
  }): Promise<boolean> {
    await this.servers.awaitHandBack(input.run.relayId)
    let server = this.servers.find(input.run.relayId)
    if (server && !server.exited && server.keep?.endedChats.has(input.sessionId)) {
      return true
    }
    if (!server || server.exited) {
      const relay = await pooledRelayRunGate(input.sessionId).catch(() => undefined)
      if (relay === undefined) {
        return false
      }
      if (!relay) {
        forgetListedProviderRelayChat(input.sessionId)
        return true
      }
      const emptyLaunch = { command: '', args: [], cwd: '' }
      const target: ReattachTarget = {
        spec: { key: input.run.relayId, launch: emptyLaunch },
        input: {
          agent: 'antigravity',
          dataDirectory: input.dataDirectory,
          launch: emptyLaunch,
          options: {}
        },
        registerInPool: false
      }
      server =
        this.servers.find(input.run.relayId) ??
        (await this.reattach(target, relay, input.run).catch(() => undefined))
      if (!server) {
        return false
      }
      this.servers.noteAttached(server.relayId, server)
    }
    if (
      !(await server.ready.then(
        () => true,
        () => false
      ))
    ) {
      return false
    }
    if (
      !(await this.disposeUnclaimed(
        server,
        input.sessionId,
        input.run.workload,
        input.providerSessionId
      ))
    ) {
      return false
    }
    this.freeIfIdle(server)
    return true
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

  private reattach = (
    target: ReattachTarget,
    relay: KeptProviderRelay,
    run: PooledRelayRun
  ): Promise<AcpSharedServer> => reattachKeptSharedServer(target, relay, run, this.host)
}
