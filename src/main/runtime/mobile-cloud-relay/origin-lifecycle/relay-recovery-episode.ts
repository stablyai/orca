import { recordRelayHistory } from '../../../observability/relay-history'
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
    recordRelayHistory('control-closed', String(code))
    this.lastFailure = relayUnavailableReasonFor(new Error(`relay_control_closed_${code}`))
  }

  /** refreshable: the pool renews the token before retrying, so this error is not final. */
  failed(error: unknown, refreshable = false): void {
    this.fatal = !refreshable && !shouldRetryRelayConnectionError(error)
    const reason = relayUnavailableReasonFor(error)
    recordRelayHistory('reconnect-failed', reason)
    // An uncoded retry error must not hide the close code that started this recovery.
    if (reason !== 'network' || !this.lastFailure) {
      this.lastFailure = reason
    }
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

  nextAttemptEnd(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      const done = (): void => {
        this.attemptWaiters.delete(done)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      this.attemptWaiters.add(done)
      signal?.addEventListener('abort', done, { once: true })
    })
  }

  attemptEnded(): void {
    const waiters = [...this.attemptWaiters]
    this.attemptWaiters.clear()
    for (const resolve of waiters) {
      resolve()
    }
  }
}
