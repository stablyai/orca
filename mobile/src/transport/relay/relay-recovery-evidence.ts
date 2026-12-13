import { RelayHostReachabilityLatch } from './relay-host-reachability-latch'
import { isExplicitCredentialRejection } from './relay-credential-eligibility'
import { relayHostReachabilityForFailure } from './relay-host-reachability-failure'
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
  // The first slow wait also publishes the refused verdict, which a pending credential's alternating cell
  // answers keep the latch from reaching on its own.
  failureDelayMs(hostOffline: boolean, failures: number, redial: boolean, floorMs: number): number {
    const slow = this.directorRefusals.slowDelayMs(this.delays, failures, floorMs)
    if (slow === null) {
      return this.delays.failureDelayMs(hostOffline, failures, redial, floorMs)
    }
    const reported = this.hostReachability.current()
    if (reported !== 'credential-refused' && reported !== 'signed-out') {
      this.hostReachability.assert('credential-refused')
    }
    return slow
  }

  // directorRefusal: the attempt's director 401, which paces retries but is not the screen's verdict.
  record(error: Error | null, directorRefusal: Error | null = error): void {
    this.pairingRejection.record(error)
    this.hostReachability.record(
      relayHostReachabilityForFailure(error),
      isExplicitCredentialRejection(error)
    )
    this.directorRefusals.note(directorRefusal)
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
