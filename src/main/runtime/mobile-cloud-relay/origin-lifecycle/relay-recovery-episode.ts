import { shouldRetryRelayConnectionError } from '../director/relay-http-client'
import {
  relayUnavailableReasonFor,
  type RelayUnavailableReason
} from '../authentication/relay-readiness'

// A pool retry is trusted over the coordinator's rebuild only for a bounded time, and never once
// it failed for a reason a retry cannot fix (a non-retryable director 4xx on the relay token).
const RECOVERY_TRUST_MS = 5 * 60_000

export class RelayRecoveryEpisode {
  private startedAt: number | null = null
  private fatal = false
  private lastFailure: RelayUnavailableReason | null = null
  private readonly attemptWaiters = new Set<() => void>()

  begin(): void {
    this.startedAt ??= Date.now()
  }

  controlClosed(code: number): void {
    this.lastFailure = relayUnavailableReasonFor(new Error(`relay_control_closed_${code}`))
  }

  failed(error: unknown): void {
    this.fatal = !shouldRetryRelayConnectionError(error)
    this.lastFailure = relayUnavailableReasonFor(error)
  }

  succeeded(): void {
    this.startedAt = null
    this.fatal = false
    this.lastFailure = null
  }

  get trusted(): boolean {
    return this.startedAt !== null && !this.fatal && Date.now() - this.startedAt < RECOVERY_TRUST_MS
  }

  /** The close code or recovery error that last took the control down, until a recovery succeeds. */
  get failure(): RelayUnavailableReason | null {
    return this.lastFailure
  }

  nextAttemptEnd(): Promise<void> {
    return new Promise((resolve) => this.attemptWaiters.add(resolve))
  }

  attemptEnded(): void {
    const waiters = [...this.attemptWaiters]
    this.attemptWaiters.clear()
    for (const resolve of waiters) {
      resolve()
    }
  }
}
