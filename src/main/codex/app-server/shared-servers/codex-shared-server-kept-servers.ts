import {
  KeptProviderRelayEndedError,
  setProviderRelayRunPlacement,
  takeProviderRelayRunPlacement,
  type KeptProviderRelay
} from '../../../provider-relay/app-provider-relays'
import { PooledRelayServers } from '../../../provider-relay/provider-relay-pooled-servers'
import { CodexSharedServer } from './codex-shared-server'
import { ProjectAgentAccessError } from '../../../agent-launch/access/project-agent-access-error'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { CodexSharedServerLease } from './codex-shared-server-lease'
import type { CodexSharedServerProcessSweep } from './codex-shared-server-chat-workload'
import {
  codexPooledRunGate,
  codexSharedRelayServerKey,
  codexSharedRelayRetainedLaunchKey,
  type CodexPooledRun,
  type CodexPooledServerPlacement
} from './codex-shared-server-kept-runs'

/** What the kept side needs from the pool that owns every server. */
type PoolHost = {
  track: (server: CodexSharedServer) => CodexSharedServer
  freed: (server: CodexSharedServer) => void
  sweep: () => CodexSharedServerProcessSweep | undefined
}

/** A pool's relayed servers by relay: where each runs, and the kept one a chat's run is on. */
export class CodexKeptServers {
  private readonly servers: PooledRelayServers<CodexSharedServer, CodexSharedServer['spec']>
  private readonly placements = new WeakMap<CodexSharedServer, CodexPooledServerPlacement>()

  constructor(private readonly host: PoolHost) {
    this.servers = new PooledRelayServers({
      reattach: (spec, relay, run) => this.reattachServer(spec, relay, run),
      validate: (spec, server) =>
        this.assertLaunchMatches(spec, server.spec.key, server.spec.retainedLaunchKey),
      validateRelay: (spec, relay) =>
        this.assertLaunchMatches(
          spec,
          codexSharedRelayServerKey(relay.info.chatKey),
          codexSharedRelayRetainedLaunchKey(relay.info.chatKey)
        )
    })
  }

  noteAttached(server: CodexSharedServer): void {
    this.servers.noteAttached(server.relayed?.attach?.info.relayId, server)
  }

  forget(server: CodexSharedServer): void {
    this.servers.forget(server)
  }

  holds(sessionId: string, relayId: string): boolean {
    return this.servers.holds(sessionId, relayId)
  }

  serverFor(
    sessionId: string,
    run: CodexPooledRun,
    spec: CodexSharedServer['spec']
  ): Promise<CodexSharedServer | null> {
    return this.servers.serverFor(sessionId, run, spec)
  }

  /** Finds or reattaches the kept server for deleting an unopened chat; never spawns a new server. */
  async serverForDelete(
    sessionId: string,
    run: CodexPooledRun
  ): Promise<{ kind: 'server'; server: CodexSharedServer } | { kind: 'ended' | 'unreachable' }> {
    await this.servers.awaitHandBack(run.relayId)
    let server = this.servers.find(run.relayId)
    if (server && !server.exited && server.keep.endedChats.has(sessionId)) {
      return { kind: 'ended' }
    }
    if (!server || server.exited) {
      if (server?.exited) {
        await server.afterReap()
        if (server.workloadVerdict() !== 'exited') {
          return { kind: 'unreachable' }
        }
      }
      let relay: KeptProviderRelay | null
      try {
        relay = await codexPooledRunGate(sessionId, { requireTreeCloseProof: true })
      } catch {
        return { kind: 'unreachable' }
      }
      if (!relay) {
        return { kind: 'ended' }
      }
      const key = codexSharedRelayServerKey(relay.info.chatKey) ?? run.relayId
      server =
        this.servers.find(run.relayId) ??
        this.reattachServer(
          { key, launch: { command: '', args: [], cwd: '' }, chatEnv: {} },
          relay,
          run
        )
    }
    try {
      await server.ready
    } catch (error) {
      if (error instanceof KeptProviderRelayEndedError) {
        try {
          const current = await codexPooledRunGate(sessionId, { requireTreeCloseProof: true })
          if (!current) {
            return { kind: 'ended' }
          }
        } catch {
          return { kind: 'unreachable' }
        }
      }
      return { kind: 'unreachable' }
    }
    return { kind: 'server', server }
  }

  private reattachServer(
    spec: CodexSharedServer['spec'],
    relay: KeptProviderRelay,
    run: CodexPooledRun
  ): CodexSharedServer {
    const originalKey = codexSharedRelayServerKey(relay.info.chatKey)
    const retainedLaunchKey = codexSharedRelayRetainedLaunchKey(relay.info.chatKey)
    this.assertLaunchMatches(spec, originalKey, retainedLaunchKey)
    const key = originalKey ?? spec.key
    const server = this.host.track(
      new CodexSharedServer(
        { ...spec, key, retainedLaunchKey },
        (freed) => this.host.freed(freed),
        undefined,
        this.host.sweep(),
        { chatKey: relay.info.chatKey, attach: relay }
      )
    )
    this.placements.set(server, { relayId: run.relayId, daemon: run.daemon })
    return server
  }

  private assertLaunchMatches(
    spec: CodexSharedServer['spec'],
    originalKey: string | null,
    retainedLaunchKey?: string
  ): void {
    if (
      spec.enforceAccountAccess &&
      originalKey !== spec.key &&
      (!retainedLaunchKey || retainedLaunchKey !== spec.retainedLaunchKey)
    ) {
      throw new AgentSessionPreSpawnError(
        new ProjectAgentAccessError(
          'Agent access: the kept Codex process has a different launch identity. If its original account is allowed, restore that account and its launch settings, reopen this chat, then stop the earlier run.'
        ),
        { reason: 'projectAgentAccessDenied' }
      )
    }
  }

  handBack(server: CodexSharedServer, open: Record<string, string[][]> | null): Promise<boolean> {
    return this.servers.handBack(this.placements.get(server)?.relayId, server, () =>
      server.keep.handToDaemon(open)
    )
  }

  /** A relayed server's chat runs there too, under its own tag; any other run ends with this app. */
  placeRun(sessionId: string, server: CodexSharedServer, lease: CodexSharedServerLease) {
    let placement = this.placements.get(server)
    if (!placement && server.relay) {
      const taken = takeProviderRelayRunPlacement(server.relayed?.chatKey ?? '')
      placement = taken.kind === 'relayed' ? taken : undefined
      if (placement) {
        this.placements.set(server, placement)
        this.servers.noteAttached(placement.relayId, server)
      }
    }
    if (placement && server.relay && lease.keepable) {
      const startedAt = server.keep.serverStartTimeMs
      setProviderRelayRunPlacement(sessionId, {
        ...placement,
        kind: 'relayed',
        workload: lease.id,
        ...(startedAt === undefined ? {} : { agentStartTimeMs: startedAt })
      })
    }
  }
}
