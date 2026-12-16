import { endProviderRelayPooledRunPart } from '../../../provider-relay/provider-relay-placed-records'
import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  setProviderRelayRunPlacement,
  takeProviderRelayRunPlacement,
  type KeptProviderRelay
} from '../../../provider-relay/app-provider-relays'
import { PooledRelayServers } from '../../../provider-relay/provider-relay-pooled-servers'
import { providerRelayRunGate } from '../../../provider-relay/provider-relay-run-liveness'
import { CodexSharedServer } from './codex-shared-server'
import type { CodexSharedServerLease } from './codex-shared-server-lease'
import type { CodexSharedServerProcessSweep } from './codex-shared-server-chat-workload'
import {
  codexPooledRunGate,
  codexPooledRunOf,
  sameCodexRun,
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

  private readonly partials = new Map<
    string,
    { run: CodexPooledRun; roots: string[]; authorized: boolean }
  >()
  private readonly ends = new Map<string, { run: CodexPooledRun; pending?: Promise<void> }>()

  constructor(private readonly host: PoolHost) {
    this.servers = new PooledRelayServers({
      reattach: (spec, relay, run) => this.reattachServer(spec, relay, run)
    })
  }

  partial(sessionId: string, run: CodexPooledRun) {
    const entry = this.partials.get(sessionId)
    return entry && sameCodexRun(entry.run, run) ? entry : undefined
  }

  private writeEnd(
    sessionId: string,
    end: { run: CodexPooledRun; pending?: Promise<void> }
  ): Promise<void> {
    const pending = Promise.resolve()
      .then(() => endProviderRelayPooledRunPart(sessionId, end.run.workload))
      .catch(() => {})
      .finally(() => {
        delete end.pending
        this.prune(sessionId)
      })
    end.pending = pending
    return pending
  }

  discard(sessionId: string, run: CodexPooledRun): void {
    if (this.partial(sessionId, run)) {
      this.partials.delete(sessionId)
    }
    const end = this.ends.get(sessionId)
    if (end && sameCodexRun(end.run, run)) {
      this.ends.delete(sessionId)
    }
  }

  prune(sessionId: string, run?: CodexPooledRun | null): void {
    const partial = this.partials.get(sessionId)
    const end = this.ends.get(sessionId)
    if (!partial && !end) {
      return
    }
    const current = run === undefined ? codexPooledRunOf(sessionId) : run
    if (partial && !sameCodexRun(partial.run, current)) {
      this.partials.delete(sessionId)
    }
    if (end && !sameCodexRun(end.run, current)) {
      this.ends.delete(sessionId)
    }
  }

  async barrier(sessionId: string, passive: boolean): Promise<CodexPooledRun | null> {
    const run = codexPooledRunOf(sessionId)
    this.prune(sessionId, run)
    const end = this.ends.get(sessionId)
    if (!run || !end) {
      return run
    }
    if (end.pending) {
      await end.pending
    }
    if (this.ends.get(sessionId) === end) {
      await (end.pending ?? this.writeEnd(sessionId, end))
    }
    // A locally ended chat can be on a live relay, so only ask after losing that relay.
    const locallyLive = () => this.servers.find(run.relayId)?.exited === false
    if (
      !passive &&
      this.ends.get(sessionId) === end &&
      sameCodexRun(run, codexPooledRunOf(sessionId)) &&
      !locallyLive() &&
      (await providerRelayRunGate(sessionId, 'unknown', { requireTreeCloseProof: true })) ===
        'gone' &&
      !locallyLive()
    ) {
      const current = codexPooledRunOf(sessionId)
      if (this.ends.get(sessionId) === end && (!current || sameCodexRun(run, current))) {
        this.discard(sessionId, run)
      }
    }
    const after = codexPooledRunOf(sessionId)
    if (passive && !after) {
      throw new KeptProviderRelayEndedError(sessionId)
    }
    if (this.ends.get(sessionId) === end) {
      throw new KeptProviderRelayUnreachableError(sessionId, 'held-by-other')
    }
    return after
  }

  clearProofs(): void {
    this.partials.clear()
    this.ends.clear()
  }

  noteAttached(server: CodexSharedServer): void {
    const ownedRun = (sessionId: string, workload: string) => {
      const run = codexPooledRunOf(sessionId)
      this.prune(sessionId, run)
      const placement = this.placements.get(server)
      return run && placement && sameCodexRun(run, { ...placement, workload }) ? run : null
    }
    server.keep.recordPartial = (sessionId, workload, roots, authorized) => {
      const run = ownedRun(sessionId, workload)
      if (!run) {
        return
      }
      const captured = this.partial(sessionId, run)
      this.partials.set(sessionId, {
        run,
        roots: [...new Set([...(captured?.roots ?? []), ...roots])],
        authorized: authorized || captured?.authorized === true
      })
    }
    server.keep.recordEnd = (sessionId, workload) => {
      const run = ownedRun(sessionId, workload)
      if (!run) {
        return this.placements.has(server) && codexPooledRunOf(sessionId) ? 'stale' : false
      }
      this.partials.delete(sessionId)
      if (!this.ends.has(sessionId)) {
        const end = { run }
        this.ends.set(sessionId, end)
        void this.writeEnd(sessionId, end)
      }
      return true
    }

    this.servers.noteAttached(server.relayed?.attach?.info.relayId, server)
  }

  forget(server: CodexSharedServer): void {
    this.servers.forget(server)
  }

  refusePartial(sessionId: string, run: CodexPooledRun): void {
    if (this.partial(sessionId, run)) {
      throw new KeptProviderRelayUnreachableError(sessionId, 'tree-close-unproven')
    }
  }

  find(run: CodexPooledRun): CodexSharedServer | undefined {
    const server = this.servers.find(run.relayId)
    return server && !server.exited && this.matches(server, run) ? server : undefined
  }

  matches(server: CodexSharedServer, run: CodexPooledRun): boolean {
    const placement = this.placements.get(server)
    return !!placement && sameCodexRun({ ...placement, workload: run.workload }, run)
  }

  holds(sessionId: string, relayId: string): boolean {
    return this.servers.holds(sessionId, relayId)
  }

  serverFor(sessionId: string, run: CodexPooledRun, spec: CodexSharedServer['spec']) {
    return this.servers.serverFor(sessionId, run, spec)
  }

  resolveServer(sessionId: string, run: CodexPooledRun, spec: CodexSharedServer['spec']) {
    return this.servers.resolveServer(sessionId, run, spec)
  }

  /** Finds or reattaches the kept server for cleanup; never spawns a new server. */
  async serverForDelete(
    sessionId: string,
    run: CodexPooledRun,
    requireTreeCloseProof = true
  ): Promise<
    { kind: 'server'; server: CodexSharedServer } | { kind: 'ended' | 'gone' | 'unreachable' }
  > {
    await this.servers.awaitHandBack(run.relayId)
    if (!sameCodexRun(run, codexPooledRunOf(sessionId))) {
      return { kind: 'unreachable' }
    }
    const spec = { key: '', launch: { command: '', args: [], cwd: '' }, chatEnv: {} }
    if (!requireTreeCloseProof) {
      return this.resolveServer(sessionId, run, spec)
    }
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
        return { kind: this.servers.holds(sessionId, run.relayId) ? 'gone' : 'ended' }
      }
      try {
        server = this.servers.find(run.relayId) ?? this.reattachServer(spec, relay, run)
      } catch (error) {
        if (error instanceof KeptProviderRelayUnreachableError) {
          return { kind: 'unreachable' }
        }
        throw error
      }
    }
    try {
      await server.ready
    } catch (error) {
      if (error instanceof KeptProviderRelayEndedError) {
        try {
          const current = await codexPooledRunGate(sessionId, { requireTreeCloseProof: true })
          if (!current) {
            return { kind: this.servers.holds(sessionId, run.relayId) ? 'gone' : 'ended' }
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
    if (relay.info.relayId !== run.relayId || relay.daemonInstance !== run.daemon.instance) {
      throw new KeptProviderRelayUnreachableError(relay.info.chatKey, 'held-by-other')
    }
    const key = codexSharedRelayServerKey(relay.info.chatKey) ?? `relay:${run.relayId}`
    // Never inherit the reattaching chat's current selection onto a pre-restart pooled server.
    const launchAccount = {
      route: 'unknown' as const,
      codexHome: null
    }
    const server = this.host.track(
      new CodexSharedServer(
        { ...spec, key, launchAccount },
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
    const previous = codexPooledRunOf(sessionId)
    this.prune(sessionId, previous?.workload === lease.id ? previous : null)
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
