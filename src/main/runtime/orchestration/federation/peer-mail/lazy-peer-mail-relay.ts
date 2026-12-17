import { loadOrchestrationDbClass } from '../../db/orchestration-db-class'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationEnvironmentTransport } from '../environment-transport'
import type { PeerMailRelay, PeerServerAnswerStatus } from './peer-mail-relay'
import { ensureFederationLiveness } from '../lease/runtime-federation-leases'

/** Defers loading the peer-mail relay and its federation/remote-owned graph until first use. */
export class LazyPeerMailRelay {
  private relay: PeerMailRelay | undefined
  private loadPromise: Promise<PeerMailRelay> | undefined
  private generation = 0

  constructor(
    private readonly runtime: OrcaRuntimeService,
    private readonly getTransport: () => OrchestrationEnvironmentTransport | null
  ) {}

  ensure(environmentId?: string, options?: { listen: true }): void {
    ensureFederationLiveness(this.runtime, this.getTransport)
    const run = (relay: PeerMailRelay) =>
      options?.listen ? relay.listen() : relay.ensure(environmentId)
    if (this.relay) {
      run(this.relay)
      return
    }
    const generation = this.generation
    // The relay reads and writes the orchestration database synchronously.
    const load = (this.loadPromise ??= Promise.all([
      import('./peer-mail-relay'),
      loadOrchestrationDbClass()
    ]).then(
      ([{ PeerMailRelay }]) => (this.relay ??= new PeerMailRelay(this.runtime, this.getTransport))
    ))
    void load
      .then((relay) => {
        if (this.generation !== generation) {
          return
        }
        run(relay)
      })
      .catch((error: unknown) => {
        if (this.generation === generation && this.loadPromise === load) {
          this.loadPromise = undefined
        }
        console.warn('[peer-mail] failed to load peer mail relay:', error)
      })
  }

  answerStatus(environmentId: string): PeerServerAnswerStatus | undefined {
    return this.relay?.answerStatus(environmentId)
  }

  stop(): void {
    this.generation += 1
    this.loadPromise = undefined
    this.relay?.stop()
  }
}
