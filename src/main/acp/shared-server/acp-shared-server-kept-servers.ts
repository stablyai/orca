import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  KeptProviderRelayUnreachableError,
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
import { AcpSharedServer } from './acp-shared-server'
import { buildPooledSharedServerConfig, type AcpSharedServerSpec } from './acp-shared-server-key'
import { launchRelayedSharedServerProcess } from './acp-shared-server-relay'
import type { AcpSharedServerPoolConfig } from './acp-shared-server-start'
import type {
  AcpSharedServerConfig,
  AcpSharedServerOpenInput,
  AcpUnprovenRelayOwner
} from './acp-shared-server-types'

type ReattachTarget = { spec: AcpSharedServerSpec; input: AcpSharedServerOpenInput }
type KeptHost = {
  isClosed: () => boolean
  register: (server: AcpSharedServer) => void
  remove: (server: AcpSharedServer) => void
  stopServer: (server: AcpSharedServer) => void
  poolConfig: AcpSharedServerPoolConfig
  serverHooks: Pick<AcpSharedServerConfig, 'onFreed' | 'onRetired' | 'onStopping'>
}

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

  settleQuitAll(servers: Iterable<AcpSharedServer>): void {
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
      ...[...all].map((server) =>
        quitting && server.keep ? (server.keep.settleQuit(), Promise.resolve(true)) : server.close()
      ),
      ...[...unprovenRelays].map((owner) => owner.close())
    ])
    all.forEach((server) => server.exited && clearExited(server))
    return results.every((result) => result.status === 'fulfilled' && result.value === true)
  }

  stopOrHandBack(server: AcpSharedServer): void {
    if (server.keep?.keepsUnopenedWork()) {
      void this.retireRelayed(server)
    } else {
      this.host.stopServer(server)
    }
  }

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
    const open = await server.keep!.fencedOpenWork()
    if (server.hasActiveLeases || providerRelayQuitting() || server.exited) {
      server.keep!.unfence()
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
    assertOpen: () => void
  ): Promise<{ server: AcpSharedServer; keptSession: AcpKeptSession; workload: string } | null> {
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
      if (!server.hasActiveLeases) {
        this.host.serverHooks.onFreed(server)
      }
      throw error
    }
    if (!server.keep?.reattached) {
      return null
    }
    const keptSession = input.resumeSessionId
      ? server.keep.claimSession(input.resumeSessionId)
      : null
    if (!keptSession) {
      server.keep.partEnded(sessionId, run.workload)
      forgetListedProviderRelayChat(sessionId)
      throw new AgentSessionPreSpawnError(new Error('agent_kept_running_unrestorable'))
    }
    if (input.keptStale?.(server.keep.launchNote)) {
      keptSession.markFreshOwed()
    }
    forgetListedProviderRelayChat(sessionId)
    noteProviderRelayReattachedFromLastRun(sessionId)
    return { server, keptSession, workload: run.workload }
  }

  private async reattach(
    { spec, input }: ReattachTarget,
    relay: KeptProviderRelay,
    run: PooledRelayRun
  ): Promise<AcpSharedServer> {
    const launched = await launchRelayedSharedServerProcess({
      ...input,
      launch: spec.launch,
      accountKey: spec.accountKey,
      attach: relay,
      placement: { kind: 'relayed', relayId: run.relayId, daemon: run.daemon },
      isCanceled: () => this.host.isClosed()
    })
    if (launched.kind !== 'relayed') {
      throw new KeptProviderRelayUnreachableError(input.sessionId ?? run.relayId)
    }
    const server = new AcpSharedServer(spec, {
      ...buildPooledSharedServerConfig(this.host.poolConfig, input, undefined, {
        ...this.host.serverHooks,
        managed: launched.managed,
        relayPlacement: launched.placement
      }),
      relay: launched
    })
    input.launchGate?.retain(server)
    input.onServerSpawned?.(server)
    launched.adoptOwner()
    if (!server.keep?.agentExited) {
      this.host.register(server)
    }
    return server
  }
}
