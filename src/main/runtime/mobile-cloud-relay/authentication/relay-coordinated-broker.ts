import type { RelayHostCloseReason } from '../../../../shared/remote-runtime/relay/relay-host-close-reason'
import type { RelayUnavailable, RelayUnavailableReason } from './relay-readiness'

export type RelayControlRecovery = {
  isRecovering(): boolean
  /** Why the control last went down, while it is not live. */
  readonly controlFailure: RelayUnavailableReason | null
  /** When the next recovery attempt starts; null while one is in flight. */
  readonly recoveryRetryAt: number | null
  /** Settles when the current recovery attempt ends, either way, or `signal` aborts. */
  recoveryAttemptSettled(signal?: AbortSignal): Promise<void>
  /** Starts the scheduled attempt now unless a server Retry-After forbids it; true if started. */
  expediteRecovery(): boolean
}

export type CoordinatedRelayBroker = {
  closeNow(hostCloseReason?: RelayHostCloseReason): void
  isLive?(): boolean
  /** A dead control whose own retry is already re-asking the director. */
  isRecovering?(): boolean
  /** The broker's own control reconnect; null once the broker is closed. */
  readonly controlRecovery?: RelayControlRecovery | null
  readonly endpoint?: { cellUrl: string } | null
}

export type RelayReadiness =
  | { ready: true; broker: CoordinatedRelayBroker }
  | ({ ready: false } & RelayUnavailable)
