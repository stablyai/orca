import type { ProviderRelayAttachResult } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { ProviderRelayOpenWork } from './provider-relay-detach-policy-for'
import { RelayedProviderOutput } from './relayed-provider-output'

type OutputOptions = ConstructorParameters<typeof RelayedProviderOutput>[0]

/**
 * Whether the work a daemon tracked when a child attached (one attach per child) still describes
 * its relay. The daemon re-reads only lines the app hasn't acked, so once the child sent an ack
 * (counted when sent, answered or not), cut held output or lost its transport, a work start may be
 * in neither: the snapshot is spent.
 */
export class RelayedProviderAttachSnapshot {
  private spent = false

  /** The child's output, with every ack it sends and every held cut spending the snapshot. */
  output(options: OutputOptions): RelayedProviderOutput {
    const { ack, onHeldCut } = options
    return new RelayedProviderOutput({
      ...options,
      ack: (...args) => {
        this.spent = true
        return ack(...args)
      },
      onHeldCut: (through) => {
        this.spent = true
        onHeldCut?.(through)
      }
    })
  }

  spend(): void {
    this.spent = true
  }

  /**
   * The work to hand back to the daemon for a reattach that never opened, so it idle-stops the
   * agent as it would have before the attach. Null when the daemon tracked none or the snapshot is
   * spent. Read once nothing more is read (after the final flush).
   */
  unopenedHandBackWork(attach: ProviderRelayAttachResult | null): ProviderRelayOpenWork | null {
    return !this.spent && attach?.openWorkTracked === true && attach.openWork
      ? attach.openWork
      : null
  }
}
