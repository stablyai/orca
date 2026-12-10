import type { PairingRelay } from '../../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { RelayControlRecovery } from '../authentication/relay-coordinated-broker'
import type { RelayUnavailableReason } from '../authentication/relay-readiness'

/** A Relay broker whose control drops and reconnects on cue, honoring the pool's recovery contract. */
export class ReconnectingRelayBroker {
  readonly hostId = 'relay-host-1'
  readonly ownerIdentityKey = 'owner-1'
  readonly endpoint = { cellUrl: 'https://cell.example.test' }
  readonly attemptWaiters = new Set<() => void>()
  private live = true
  private recovering = false
  private retryAt: number | null = null
  private failure: RelayUnavailableReason | null = null
  private closed = false

  isLive(): boolean {
    return !this.closed && this.live
  }

  isRecovering(): boolean {
    return !this.closed && this.recovering
  }

  get controlRecovery(): RelayControlRecovery | null {
    if (this.closed) {
      return null
    }
    return {
      isRecovering: () => this.isRecovering(),
      controlFailure: this.live ? null : this.failure,
      recoveryRetryAt: this.retryAt,
      recoveryAttemptSettled: (signal) =>
        new Promise((resolve) => {
          const done = (): void => {
            this.attemptWaiters.delete(done)
            resolve()
          }
          this.attemptWaiters.add(done)
          signal?.addEventListener('abort', done, { once: true })
        })
    }
  }

  /** The control closed with `code`; `retryAt` null means a recovery attempt is in flight. */
  drop(code: number, retryAt: number | null = null): void {
    this.live = false
    this.recovering = true
    this.failure = `control_closed_${code}`
    this.retryAt = retryAt
  }

  endAttempt(recovered: boolean): void {
    if (recovered) {
      this.live = true
      this.recovering = false
      this.failure = null
    }
    for (const done of this.attemptWaiters) {
      done()
    }
  }

  closeNow(): void {
    this.closed = true
    this.endAttempt(false)
  }

  async createPairingRelay(relayDeviceId: string): Promise<PairingRelay> {
    if (!this.isLive()) {
      throw new Error(`relay_${this.failure ?? 'control_not_active'}`)
    }
    return {
      v: 1,
      directorUrl: 'https://director.example.test',
      cellUrl: this.endpoint.cellUrl,
      assignmentEpoch: 1,
      relayHostId: this.hostId,
      inviteToken: `invite-${relayDeviceId}`,
      inviteExpiresAt: 1_800_000_060_000,
      e2eeFraming: 2
    }
  }
}
