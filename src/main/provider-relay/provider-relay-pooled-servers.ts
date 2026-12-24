import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  type KeptProviderRelay
} from './app-provider-relays'
import { pooledRelayRunGate, type PooledRelayRun } from './provider-relay-pooled-runs'

export type PooledRelayServer = {
  readonly exited: boolean
  readonly ready: Promise<unknown>
  readonly keep?: { readonly endedChats: ReadonlySet<string> } | undefined
}

/** Relayed shared servers by relay: attaches each kept relay once across all its chats. */
export class PooledRelayServers<S extends PooledRelayServer, Spec> {
  private readonly byRelay = new Map<string, S>()
  private readonly relayIds = new WeakMap<S, string>()
  private readonly handing = new Map<string, Promise<boolean>>()
  private readonly attaching = new Map<string, Promise<S>>()

  constructor(
    private readonly host: {
      reattach: (spec: Spec, relay: KeptProviderRelay, run: PooledRelayRun) => S | Promise<S>
    }
  ) {}

  private bindRelay(relayId: string, server: S): void {
    this.byRelay.set(relayId, server)
    this.relayIds.set(server, relayId)
  }

  noteAttached(relayId: string | undefined, server: S): void {
    if (relayId) {
      this.bindRelay(relayId, server)
    }
  }

  forget(server: S): void {
    const relayId = this.relayIds.get(server)
    if (relayId !== undefined && this.byRelay.get(relayId) === server) {
      this.byRelay.delete(relayId)
    }
    this.relayIds.delete(server)
  }

  holds(sessionId: string, relayId: string): boolean {
    const server = this.byRelay.get(relayId)
    return !server || server.exited || !server.keep?.endedChats.has(sessionId)
  }

  find = (relayId: string): S | undefined => this.byRelay.get(relayId)

  async awaitHandBack(relayId: string): Promise<void> {
    await this.handing.get(relayId)
  }

  async serverFor(sessionId: string, run: PooledRelayRun, spec: Spec): Promise<S | null> {
    const resolved = await this.resolveServer(sessionId, run, spec)
    return resolved.kind === 'server' ? resolved.server : null
  }

  async resolveServer(
    sessionId: string,
    run: PooledRelayRun,
    spec: Spec
  ): Promise<{ kind: 'server'; server: S } | { kind: 'ended' | 'gone' }> {
    const missing = () => ({ kind: this.holds(sessionId, run.relayId) ? 'gone' : 'ended' }) as const
    const gate = () =>
      pooledRelayRunGate(sessionId).catch((error: unknown) => {
        if (error instanceof KeptProviderRelayEndedError && !this.holds(sessionId, run.relayId)) {
          return null
        }
        throw error
      })
    await this.handing.get(run.relayId)
    let server = this.byRelay.get(run.relayId)
    if (server && !server.exited && server.keep?.endedChats.has(sessionId)) {
      return { kind: 'ended' }
    }
    if (!server || server.exited) {
      const relay = await gate()
      if (!relay) {
        return missing()
      }
      server = this.byRelay.get(run.relayId)
      if (!server || server.exited) {
        try {
          server = await this.attachOnce(sessionId, spec, relay, run)
        } catch {
          const current = await gate()
          if (!current) {
            return missing()
          }
          throw new KeptProviderRelayUnreachableError(sessionId, 'attach-failed')
        }
      }
    }
    if (server.keep?.endedChats.has(sessionId) && !server.exited) {
      return { kind: 'ended' }
    }
    try {
      await server.ready
    } catch {
      if (this.byRelay.get(run.relayId) === server) {
        this.byRelay.delete(run.relayId)
      }
      const current = await gate()
      if (!current) {
        return missing()
      }
      throw new KeptProviderRelayUnreachableError(sessionId, 'attach-failed')
    }
    return { kind: 'server', server }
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
      } catch (error) {
        if (error instanceof KeptProviderRelayEndedError) {
          throw error
        }
        throw new KeptProviderRelayUnreachableError(sessionId, 'attach-failed')
      }
      if (!(started instanceof Promise)) {
        this.bindRelay(run.relayId, started)
        return started
      }
      pending = started.then((s) => (this.bindRelay(run.relayId, s), s))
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
    } catch (error) {
      if (error instanceof KeptProviderRelayEndedError) {
        throw error
      }
      throw new KeptProviderRelayUnreachableError(sessionId, 'attach-failed')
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
