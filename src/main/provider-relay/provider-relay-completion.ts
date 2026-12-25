import type { ProviderRelayAttachResult } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import {
  captureProviderRelayObservation,
  tracksProviderRelayOwnership
} from './provider-relay-ownership'
import { noteProviderRelayOutputEnded } from './provider-relay-agent-capabilities'

/** Settles managed ownership using removal evidence from the authenticated connection. */
export class ProviderRelayCompletion {
  private endedOn?: Map<string, number>

  constructor(
    private readonly client: DaemonClient,
    private readonly listRelay: (relayId: string) => Promise<unknown>
  ) {}

  ack(relayId: string, send: () => Promise<unknown>): Promise<unknown> {
    const observed = this.capture(relayId)
    const reply = send()
    return observed
      ? reply.then((result) => {
          if (
            jsonProperty(result, 'removedOn') === observed.instance &&
            this.client.getAuthenticatedConnectionGeneration() === observed.generation
          ) {
            observed.settle()
          }
          return result
        })
      : reply
  }

  attach(
    relayId: string,
    stillBound: () => boolean,
    send: () => Promise<ProviderRelayAttachResult>
  ): Promise<ProviderRelayAttachResult> {
    const observed = this.capture(relayId)
    const reply = send()
    return observed
      ? reply.then((result) => {
          if (
            result.exit &&
            stillBound() &&
            this.client.getAuthenticatedConnectionGeneration() === observed.generation
          ) {
            this.noteExit(relayId, observed.generation)
          }
          return result
        })
      : reply
  }

  exit(relayId: string): void {
    const instance = this.client.getDaemonIdentity()?.launchNonce
    if (instance) {
      noteProviderRelayOutputEnded(instance, relayId)
    }
    const observed = this.capture(relayId)
    if (observed) {
      this.noteExit(relayId, observed.generation)
    }
  }

  forget(relayId: string): void {
    this.endedOn?.delete(relayId)
  }

  disconnect(): void {
    this.endedOn?.clear()
  }

  released(relayId: string): void {
    const generation = this.endedOn?.get(relayId)
    this.forget(relayId)
    // The final ack may have settled the observation already.
    const observed = generation === undefined ? null : this.capture(relayId)
    if (!observed || observed.generation !== generation) {
      return
    }
    void this.listRelay(relayId).then(
      (reply) => {
        const relays = jsonProperty(reply, 'relays')
        if (
          jsonProperty(reply, 'daemonInstance') === observed.instance &&
          this.client.getAuthenticatedConnectionGeneration() === generation &&
          Array.isArray(relays) &&
          relays.every((relay) => {
            const id = jsonProperty(relay, 'relayId')
            return typeof id === 'string' && id !== relayId
          })
        ) {
          observed.settle()
        }
      },
      () => {}
    )
  }

  private capture(relayId: string) {
    if (!tracksProviderRelayOwnership()) {
      return null
    }
    const instance = this.client.getDaemonIdentity()?.launchNonce
    const settle = instance && captureProviderRelayObservation(instance, relayId)
    const generation = settle ? this.client.getAuthenticatedConnectionGeneration() : null
    return instance && settle && generation !== null ? { instance, settle, generation } : null
  }

  private noteExit(relayId: string, generation: number): void {
    this.endedOn ??= new Map()
    this.endedOn.set(relayId, generation)
  }
}
