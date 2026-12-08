import {
  KeptProviderRelayEndedError,
  setProviderRelayRunPlacement,
  takeProviderRelayRunPlacement,
  type KeptProviderRelay
} from '../../../provider-relay/app-provider-relays'
import { PooledRelayServers } from '../../../provider-relay/provider-relay-pooled-servers'
import { CodexSharedServer } from './codex-shared-server'
import type { CodexSharedServerLease } from './codex-shared-server-lease'
import type { CodexSharedServerProcessSweep } from './codex-shared-server-chat-workload'
import type { ProviderRelayDeleteRun } from '../../../provider-relay/provider-relay-delete-proof'
import {
  codexPooledRunGateForDelete,
  codexSharedRelayServerKey,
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
      endedHere: (sessionId, run) =>
        this.endedWorkload(sessionId, run.relayId, run.daemon.instance) === run.workload
    })
  }

  noteAttached(server: CodexSharedServer): void {
    this.servers.noteAttached(server.relayed?.attach?.info.relayId, server)
  }

  forget(server: CodexSharedServer): void {
    this.servers.forget(server)
  }

  endedWorkload(sessionId: string, relayId: string, instance: string): string | undefined {
    const server = this.servers.find(relayId)
    return server && !server.exited && this.placements.get(server)?.daemon.instance === instance
      ? server.keep.endedChats.get(sessionId)
      : undefined
  }

  serverFor(
    sessionId: string,
    run: CodexPooledRun,
    spec: CodexSharedServer['spec']
  ): Promise<CodexSharedServer | null> {
    return this.servers.serverFor(sessionId, run, spec)
  }

  /** Finds or reattaches the kept server for deleting an unopened chat; never spawns a new server.
   *  `captured`: the record's run when the delete began, which every daemon answer must be about. */
  async serverForDelete(
    sessionId: string,
    run: CodexPooledRun,
    captured: ProviderRelayDeleteRun
  ): Promise<{ kind: 'server'; server: CodexSharedServer } | { kind: 'ended' | 'unreachable' }> {
    await this.servers.awaitHandBack(run.relayId)
    let server = this.servers.find(run.relayId)
    if (this.endedWorkload(sessionId, run.relayId, run.daemon.instance) === run.workload) {
      return { kind: 'ended' }
    }
    if (!server || server.exited) {
      if (server?.exited) {
        await server.afterReap()
        if (!server.keep.exitUnobserved && server.workloadVerdict() !== 'exited') {
          return { kind: 'unreachable' }
        }
      }
      let relay: KeptProviderRelay | null
      try {
        relay = await codexPooledRunGateForDelete(sessionId, captured)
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
    if (this.placements.get(server)?.daemon.instance !== run.daemon.instance) {
      return { kind: 'unreachable' }
    }
    try {
      await server.ready
    } catch (error) {
      if (error instanceof KeptProviderRelayEndedError) {
        try {
          const current = await codexPooledRunGateForDelete(sessionId, captured)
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
    const key = codexSharedRelayServerKey(relay.info.chatKey) ?? spec.key
    const server = this.host.track(
      new CodexSharedServer(
        { ...spec, key },
        (freed) => this.host.freed(freed),
        undefined,
        this.host.sweep(),
        { chatKey: relay.info.chatKey, attach: relay }
      )
    )
    this.placements.set(server, { relayId: run.relayId, daemon: run.daemon })
    return server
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
