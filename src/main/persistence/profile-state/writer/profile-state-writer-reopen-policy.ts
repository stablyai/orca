import { storageCapacityErrorCode } from '../../../../shared/errors/storage-capacity-error'
import { isSqliteStorageFailure } from '../../../sqlite/sqlite-read-failure'

const REOPEN_LOG_INTERVAL_MS = 10 * 60_000
const MAX_REOPEN_BACKOFF_MS = 60_000

/** Which open failed; a `reopen` always follows a writer that opened in this session. */
export type ProfileStateOpenAttempt = 'first-start' | 'reopen' | 'sync-fallback'

/** Counts idle-writer reopens and spaces out retries after a failed one, so saving never wedges. */
export class ProfileStateWriterReopenPolicy {
  private reopens = 0
  private lastLogMs: number | undefined
  private failure: { error: unknown; failures: number; retryAtMs: number } | undefined
  private bypassOnce = false
  private interrupted: unknown
  private delayed = false

  constructor(
    private readonly now: () => number = Date.now,
    private readonly onSaveDelayChanged?: (delayed: boolean) => void
  ) {}

  get count(): number {
    return this.reopens
  }

  /** Throws the last failure while its backoff lasts; nothing is spawned meanwhile. */
  admit(): void {
    if (this.bypassOnce) {
      this.bypassOnce = false
      return
    }
    if (this.failure && this.now() < this.failure.retryAtMs) {
      throw this.failure.error
    }
  }

  /** A final or maintenance flush gets one attempt even inside a backoff. */
  bypassBackoffOnce(): void {
    this.bypassOnce = this.failure !== undefined
  }

  /** Writes just over the idle window apart churn the thread; one line per window keeps that visible. */
  recordAttempt(): void {
    this.reopens += 1
    const now = this.now()
    if (this.lastLogMs !== undefined && now - this.lastLogMs < REOPEN_LOG_INTERVAL_MS) {
      return
    }
    this.lastLogMs = now
    console.info(`[persistence] Reopened the idle profile writer (${this.reopens} reopens so far)`)
  }

  /** The interrupted write a reopen recovers from; a refused reopen reports it, not its revision conflict. */
  recoverFrom(error: unknown): void {
    this.interrupted = error
  }

  terminalFailure(error: unknown): unknown {
    return this.interrupted ?? error
  }

  recordSuccess(): void {
    this.failure = undefined
    this.reportDelay(false)
    this.interrupted = undefined
    // A bypass granted during a backoff must not carry over to a later, unrelated one.
    this.bypassOnce = false
  }

  recordSlowStart(): void {
    this.reportDelay(true)
  }

  recordFailure(error: unknown, attempt: ProfileStateOpenAttempt): { retryInMs: number } | null {
    if (
      isTerminalOpenFailure(error, attempt) ||
      (attempt === 'first-start' && !isRetryableStartFailure(error))
    ) {
      this.failure = undefined
      this.reportDelay(false)
      return null
    }
    const failures = (this.failure?.failures ?? 0) + 1
    // The first retry is immediate; repeated failures back off up to a minute.
    const retryInMs =
      failures === 1 ? 0 : Math.min(1_000 * 2 ** (failures - 2), MAX_REOPEN_BACKOFF_MS)
    this.failure = { error, failures, retryAtMs: this.now() + retryInMs }
    this.reportDelay(true)
    console.warn(
      `[persistence] Could not start the profile writer. Retrying in ${retryInMs} ms.`,
      error
    )
    return { retryInMs }
  }

  private reportDelay(delayed: boolean): void {
    if (this.delayed === delayed) {
      return
    }
    this.delayed = delayed
    try {
      this.onSaveDelayChanged?.(delayed)
    } catch (error) {
      console.error('[persistence] Could not report delayed saving:', error)
    }
  }
}

function isRetryableStartFailure(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined
  return (
    storageCapacityErrorCode(error) !== null ||
    isSqliteStorageFailure(error) ||
    isSqliteStorageFailure(cause)
  )
}

/** A throwing listener must not replace the conflict the caller is about to see. */
export function reportTerminalReopenFailure(
  onFailure: ((error: Error) => void) | undefined,
  error: unknown
): void {
  try {
    onFailure?.(error instanceof Error ? error : new Error(String(error)))
  } catch (notificationError) {
    console.error('[persistence] Could not report stopped saving:', notificationError)
  }
}

function isTerminalOpenFailure(error: unknown, attempt: ProfileStateOpenAttempt): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'profile-state-revision-conflict' ||
      // An earlier open proved shared memory works here; a full disk raises the same error.
      (attempt !== 'reopen' && error.code === 'wal-shm-unsupported'))
  )
}
