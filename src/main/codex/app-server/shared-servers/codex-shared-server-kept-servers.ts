import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  setProviderRelayRunPlacement,
  takeProviderRelayRunPlacement,
  type KeptProviderRelay
} from '../../../provider-relay/app-provider-relays'
import { CodexSharedServer } from './codex-shared-server'
import type { CodexSharedServerLease } from './codex-shared-server-lease'
import type { CodexSharedServerProcessSweep } from './codex-shared-server-chat-workload'
import type { ProviderRelayDeleteRun } from '../../../provider-relay/provider-relay-delete-proof'
import {
  codexPooledRunGate,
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
  private readonly byRelay = new Map<string, CodexSharedServer>()
  private readonly relayIds = new WeakMap<CodexSharedServer, string>()
  private readonly placements = new WeakMap<CodexSharedServer, CodexPooledServerPlacement>()
  /** Hand-backs under way; an open of one of their chats waits, then reattaches. */
  private readonly handing = new Map<string, Promise<boolean>>()

  constructor(private readonly host: PoolHost) {}

  private bindRelay(relayId: string, server: CodexSharedServer): void {
    this.byRelay.set(relayId, server)
    this.relayIds.set(server, relayId)
  }

  /** A reattached server is found by its relay from the start. */
  noteAttached(server: CodexSharedServer): void {
    const relayId = server.relayed?.attach?.info.relayId
    if (relayId) {
      this.bindRelay(relayId, server)
    }
  }

  forget(server: CodexSharedServer): void {
    const relayId = this.relayIds.get(server)
    if (relayId !== undefined && this.byRelay.get(relayId) === server) {
      this.byRelay.delete(relayId)
    }
    this.relayIds.delete(server)
  }

  endedWorkload(sessionId: string, relayId: string, instance: string): string | undefined {
    const server = this.byRelay.get(relayId)
    return server && !server.exited && this.placements.get(server)?.daemon.instance === instance
      ? server.keep.endedChats.get(sessionId)
      : undefined
  }

  /** The kept server this chat's run is on, attached once for all its chats; null for a new run. */
  async serverFor(
    sessionId: string,
    run: CodexPooledRun,
    spec: CodexSharedServer['spec']
  ): Promise<CodexSharedServer | null> {
    await this.handing.get(run.relayId)
    let server = this.byRelay.get(run.relayId)
    if (this.endedWorkload(sessionId, run.relayId, run.daemon.instance) === run.workload) {
      // Its part here was proven over: its next run is a new one.
      return null
    }
    if (!server || server.exited) {
      const relay = await codexPooledRunGate(sessionId)
      if (!relay) {
        // Its daemon ended it: the chat opens fresh and catches up from Codex's history.
        return null
      }
      server = this.byRelay.get(run.relayId) ?? this.reattachServer(spec, relay, run)
    }
    try {
      await server.ready
    } catch (error) {
      if (error instanceof KeptProviderRelayEndedError) {
        const current = await codexPooledRunGate(sessionId)
        if (!current) {
          return null
        }
      }
      // Still kept by its daemon start, maybe: never a second writer beside it.
      throw new KeptProviderRelayUnreachableError(sessionId)
    }
    return server
  }

  /** Finds or reattaches the kept server for deleting an unopened chat; never spawns a new server.
   *  `captured`: the record's run when the delete began, which every daemon answer must be about. */
  async serverForDelete(
    sessionId: string,
    run: CodexPooledRun,
    captured: ProviderRelayDeleteRun
  ): Promise<{ kind: 'server'; server: CodexSharedServer } | { kind: 'ended' | 'unreachable' }> {
    await this.handing.get(run.relayId)
    let server = this.byRelay.get(run.relayId)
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
        this.byRelay.get(run.relayId) ??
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
    // Filed under its own launch's key: a fresh run of another launch (an updated Codex) never
    // finds it, while one of the same launch does, whatever this opener's key came out as.
    this.placements.set(server, { relayId: run.relayId, daemon: run.daemon })
    return server
  }

  /** No chat here is open on this kept server: it goes back to its daemon with the open work Codex
   *  reported. False when it couldn't. */
  handBack(server: CodexSharedServer, open: Record<string, string[][]> | null): Promise<boolean> {
    const relayId = this.placements.get(server)?.relayId
    this.forget(server)
    const handing = server.keep.handToDaemon(open)
    if (relayId) {
      this.handing.set(relayId, handing)
      void handing.finally(() => this.handing.delete(relayId))
    }
    return handing
  }

  /** A relayed server's chat runs there too, under its own tag; any other run ends with this app. */
  placeRun(sessionId: string, server: CodexSharedServer, lease: CodexSharedServerLease) {
    let placement = this.placements.get(server)
    if (!placement && server.relay) {
      const taken = takeProviderRelayRunPlacement(server.relayed?.chatKey ?? '')
      placement = taken.kind === 'relayed' ? taken : undefined
      if (placement) {
        this.placements.set(server, placement)
        this.bindRelay(placement.relayId, server)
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
