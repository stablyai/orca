import { KeptProviderRelayUnreachableError, type KeptProviderRelay } from './app-provider-relays'
import { pooledRelayRunGate, type PooledRelayRun } from './provider-relay-pooled-runs'

export type PooledRelayServer = {
  readonly exited: boolean
  readonly ready: Promise<unknown>
  readonly keep?: { readonly endedChats: ReadonlySet<string> } | undefined
}

/** Relayed shared servers by relay: attaches each kept relay once across all its chats. */
export class PooledRelayServers<S extends PooledRelayServer, Spec> {
  private readonly byRelay = new Map<string, S>()
  private readonly handing = new Map<string, Promise<boolean>>()
  private readonly attaching = new Map<string, Promise<S>>()

  constructor(
    private readonly host: {
      reattach: (spec: Spec, relay: KeptProviderRelay, run: PooledRelayRun) => S | Promise<S>
    }
  ) {}

  noteAttached(relayId: string | undefined, server: S): void {
    if (relayId) {
      this.byRelay.set(relayId, server)
    }
  }

  forget(server: S): void {
    for (const [relayId, held] of this.byRelay) {
      if (held === server) {
        this.byRelay.delete(relayId)
      }
    }
  }

  holds(sessionId: string, relayId: string): boolean {
    const server = this.byRelay.get(relayId)
    return !server || server.exited || !server.keep?.endedChats.has(sessionId)
  }

  find = (relayId: string): S | undefined => this.byRelay.get(relayId)

  allServers = (): Iterable<S> => this.byRelay.values()

  async awaitHandBack(relayId: string): Promise<void> {
    await this.handing.get(relayId)
  }

  async serverFor(sessionId: string, run: PooledRelayRun, spec: Spec): Promise<S | null> {
    await this.handing.get(run.relayId)
    let server = this.byRelay.get(run.relayId)
    if (server && !server.exited && server.keep?.endedChats.has(sessionId)) {
      return null
    }
    if (!server || server.exited) {
      const relay = await pooledRelayRunGate(sessionId)
      if (!relay) {
        return null
      }
      server = this.byRelay.get(run.relayId)
      if (!server || server.exited) {
        server = await this.attachOnce(sessionId, spec, relay, run)
      }
    }
    if (server.keep?.endedChats.has(sessionId) && !server.exited) {
      return null
    }
    try {
      await server.ready
    } catch {
      throw new KeptProviderRelayUnreachableError(sessionId)
    }
    return server
  }

  private async attachOnce(
    sessionId: string,
    spec: Spec,
    relay: KeptProviderRelay,
    run: PooledRelayRun
  ): Promise<S> {
    let pending = this.attaching.get(run.relayId)
    if (!pending) {
      let started: S | Promise<S>
      try {
        started = this.host.reattach(spec, relay, run)
      } catch {
        throw new KeptProviderRelayUnreachableError(sessionId)
      }
      if (!(started instanceof Promise)) {
        this.byRelay.set(run.relayId, started)
        return started
      }
      pending = started.then((s) => (this.byRelay.set(run.relayId, s), s))
      this.attaching.set(run.relayId, pending)
      const clearPending = (): void => {
        if (this.attaching.get(run.relayId) === pending) {
          this.attaching.delete(run.relayId)
        }
      }
      void pending.then(clearPending, clearPending)
    }
    try {
      return await pending
    } catch {
      throw new KeptProviderRelayUnreachableError(sessionId)
    }
  }

  handBack(relayId: string | undefined, server: S, hand: () => Promise<boolean>): Promise<boolean> {
    this.forget(server)
    const handing = hand()
    if (relayId) {
      this.handing.set(relayId, handing)
      const clearHanding = (): void => {
        if (this.handing.get(relayId) === handing) {
          this.handing.delete(relayId)
        }
      }
      void handing.then(clearHanding, clearHanding)
    }
    return handing
  }
}
