import { RelayHostReachabilityLatch } from './relay-host-reachability-latch'
import { RelayPairingRejectionLatch } from './relay-pairing-rejection-latch'
import { RelayDirectorRefusalStreak } from './relay-director-refusal-streak'
import type { RelayRetryDelays } from './mobile-relay-retry-delays'
import type { RelayHostReachability } from './relay-host-reachability'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'

export type RelayRecoveryReporter = Pick<
  StableLogicalRpcClient,
  'setRecoveryAttempt' | 'setPairingRejected' | 'setRelayHostReachability'
>

// Clear pairing rejection and host reachability together only after authenticated success on either path.
export class RelayRecoveryEvidence {
  private readonly pairingRejection = new RelayPairingRejectionLatch()
  private readonly hostReachability = new RelayHostReachabilityLatch()
  private readonly directorRefusals: RelayDirectorRefusalStreak

  constructor(
    private readonly delays: RelayRetryDelays,
    now: () => number
  ) {
    this.directorRefusals = new RelayDirectorRefusalStreak(now)
  }

  reportTo(
    logical: Pick<RelayRecoveryReporter, 'setPairingRejected' | 'setRelayHostReachability'>
  ): void {
    this.pairingRejection.reportTo(logical.setPairingRejected)
    this.hostReachability.reportTo(logical.setRelayHostReachability)
  }

  // Paces a failed dial's retry by the same evidence that shows "Relay refused access".
  failureDelayMs(hostOffline: boolean, failures: number, redial: boolean, floorMs: number): number {
    return (
      this.directorRefusals.slowDelayMs(this.delays, failures, floorMs) ??
      this.delays.failureDelayMs(hostOffline, failures, redial, floorMs)
    )
  }

  record(error: Error | null): void {
    this.pairingRejection.record(error)
    this.hostReachability.record(error)
    this.directorRefusals.note(error)
  }

  assert(reachability: RelayHostReachability): void {
    this.hostReachability.assert(reachability)
  }

  clear(): void {
    this.pairingRejection.clear()
    this.hostReachability.clear()
    this.directorRefusals.clear()
  }
}
