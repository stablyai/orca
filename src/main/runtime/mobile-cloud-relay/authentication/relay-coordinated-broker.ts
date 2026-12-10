import type { RelayHostCloseReason } from '../../../../shared/remote-runtime/relay/relay-host-close-reason'
import type { RelayUnavailable, RelayUnavailableReason } from './relay-readiness'

export type CoordinatedRelayBroker = {
  closeNow(hostCloseReason?: RelayHostCloseReason): void
  isLive?(): boolean
  /** A dead control whose own retry is already re-asking the director. */
  isRecovering?(): boolean
  /** Settles when the current recovery attempt ends, either way. */
  recoveryAttemptSettled?(): Promise<void>
  /** Why the control last went down, while it is not live. */
  readonly controlFailure?: RelayUnavailableReason | null
  readonly endpoint?: { cellUrl: string } | null
}

export type RelayReadiness =
  | { ready: true; broker: CoordinatedRelayBroker }
  | ({ ready: false } & RelayUnavailable)
