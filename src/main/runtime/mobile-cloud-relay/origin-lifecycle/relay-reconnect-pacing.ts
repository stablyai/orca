import { MOBILE_RELAY_CLOSE_CODE } from '#shared/remote-runtime/relay/mobile-relay-close-codes'
import { RelayRetrySchedule } from '../authentication/relay-retry-schedule'

// An edge restart or drain drops every host on it in the same instant; reconnecting at once turns
// that into a burst of director assigns. Each unexpected loss waits U(0, spread) first.
const RECONNECT_SPREAD_MS = 3_000
// Drain closes the control at once (4503), so phones are offline for this wait; it stays well
// inside the edge's 30 s orphan resume grace.
const DRAIN_SPREAD_MS = 10_000
// An expired token: spread the forced refresh, then re-assign with the new token.
const AUTH_SPREAD_MS = 2_000

// Only a connection that lived this long earns a fresh backoff. A flapping path keeps backing off
// from at most this ladder step (64 s), so a flaky host is never stranded at the 5 min ceiling
// while a failing director still climbs to it.
const STABLE_CONNECTION_MS = 60_000
const SHORT_LIVED_MAX_STEP = 6
const FIRST_RECONNECT_MAX_MS = 60_000

// Data-path recovery re-asks the director at most once a minute per host, whichever origin asks.
const DATA_PATH_RECOVERY_INTERVAL_MS = 60_000

// A connected host refused at its epoch: after an answer it re-asks this seldom, after a failed ask
// sooner, doubling up to the same interval. Each wait is jittered up to twice its length.
const REFUSED_EPOCH_ASK_INTERVAL_MS = 5 * 60_000
const REFUSED_EPOCH_ASK_RETRY_MS = 30_000

// The director answered and only a cell it newly named failed: retry that once sooner. Director
// failures, and any cell failing again in the same episode (even alternating A, B, A), keep the
// full backoff: every retry re-asks the director, so a short cap on dead cells would multiply
// director load for every host on them.
const CELL_CONNECT_RETRY_MAX_MS = 60_000

/** What started a recovery episode; scheduled retries within an episode carry no cause. */
export type RelayReconnectCause =
  | { kind: 'drain' }
  | { kind: 'close'; code: number }
  | { kind: 'data-path' }

function spreadMsFor(cause: RelayReconnectCause): number {
  if (cause.kind === 'drain') {
    return DRAIN_SPREAD_MS
  }
  if (cause.kind === 'close' && cause.code === MOBILE_RELAY_CLOSE_CODE.DRAINING) {
    return DRAIN_SPREAD_MS
  }
  if (cause.kind === 'close' && cause.code === MOBILE_RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL) {
    return AUTH_SPREAD_MS
  }
  return RECONNECT_SPREAD_MS
}

/** How long a host waits before each re-assign of a control recovery, and how it dials. */
export class RelayReconnectPacing {
  readonly retry: RelayRetrySchedule
  private firstWait: {
    timer: ReturnType<typeof setTimeout>
    dueAt: number
    end: () => void
  } | null = null
  private connectedAt: number | null = null
  private spreadMs = 0
  private cause: RelayReconnectCause | null = null
  // Cells that failed since the last success: each gets the short cap once.
  private readonly failedCells = new Set<string>()
  private lastDataPathRecoveryAt: number | null = null
  private nextRefusedEpochAskAt = 0
  private failedRefusedEpochAsks = 0
  /** Dial the alternate path later: the edge is likely overloaded, and a second dial adds load. */
  degraded = false

  constructor(private readonly random: () => number = Math.random) {
    this.retry = new RelayRetrySchedule(random)
  }

  /** When the first re-assign of an episode starts, while it is still waiting out its spread. */
  get firstAttemptAt(): number | null {
    return this.firstWait?.dueAt ?? null
  }

  connected(): void {
    this.connectedAt = Date.now()
    this.failedCells.clear()
  }

  allowDataPathRecovery(): boolean {
    const now = Date.now()
    const last = this.lastDataPathRecoveryAt
    if (last !== null && now - last < DATA_PATH_RECOVERY_INTERVAL_MS) {
      return false
    }
    this.lastDataPathRecoveryAt = now
    return true
  }

  /** True books the ask: no other is allowed until its outcome is reported. */
  allowRefusedEpochAsk(): boolean {
    if (Date.now() < this.nextRefusedEpochAskAt) {
      return false
    }
    this.nextRefusedEpochAskAt = Infinity
    return true
  }

  refusedEpochAskAnswered(): void {
    this.failedRefusedEpochAsks = 0
    this.nextRefusedEpochAskAt = Date.now() + this.jittered(REFUSED_EPOCH_ASK_INTERVAL_MS)
  }

  refusedEpochAskFailed(retryAfterMs: number): void {
    const backoff = Math.min(
      REFUSED_EPOCH_ASK_INTERVAL_MS,
      REFUSED_EPOCH_ASK_RETRY_MS * 2 ** this.failedRefusedEpochAsks++
    )
    this.nextRefusedEpochAskAt = Date.now() + this.jittered(Math.max(backoff, retryAfterMs))
  }

  private jittered(ms: number): number {
    return ms * (1 + this.random())
  }

  /** The current recovery episode began with the control closing (not a drain or data-path ask). */
  get closeCaused(): boolean {
    return this.cause?.kind === 'close'
  }

  /** Starts a recovery episode and returns its first-reconnect delay. */
  begin(cause: RelayReconnectCause): number {
    const stable =
      this.connectedAt !== null && Date.now() - this.connectedAt >= STABLE_CONNECTION_MS
    if (stable) {
      this.retry.reset()
    } else {
      this.retry.limitAttempts(SHORT_LIVED_MAX_STEP)
    }
    this.cause = cause
    this.spreadMs = spreadMsFor(cause)
    this.degraded = !stable
    return this.retry.nextDelayMs(0, FIRST_RECONNECT_MAX_MS, this.spreadMs)
  }

  waitFirstAttempt(ms: number): Promise<void> {
    this.runFirstAttemptNow()
    return new Promise((end) => {
      const timer = setTimeout(() => this.runFirstAttemptNow(), ms)
      timer.unref?.()
      this.firstWait = { timer, dueAt: Date.now() + ms, end }
    })
  }

  /** Pulls the next attempt forward: the first wait always, a retry unless Retry-After forbids. */
  runNow(): boolean {
    return this.runFirstAttemptNow() || this.retry.runNow()
  }

  cancel(): void {
    this.retry.cancel()
    this.runFirstAttemptNow()
  }

  /** Ends the first wait early (a user is waiting, or the pool closed); the waiter re-checks. */
  private runFirstAttemptNow(): boolean {
    const wait = this.firstWait
    if (!wait) {
      return false
    }
    this.firstWait = null
    clearTimeout(wait.timer)
    wait.end()
    return true
  }

  scheduleRetry(retryAfterMs: number, retry: () => void, answeredCellUrl: string | null): void {
    this.degraded = true
    const newCell = answeredCellUrl !== null && this.isNewCellFailure(answeredCellUrl)
    // A shared Retry-After re-synchronizes the hosts the first spread separated: keep that spread.
    this.retry.schedule(
      retryAfterMs,
      retry,
      newCell ? CELL_CONNECT_RETRY_MAX_MS : undefined,
      retryAfterMs > 0 ? this.spreadMs : 0
    )
  }

  private isNewCellFailure(cellUrl: string): boolean {
    const repeated = this.failedCells.has(cellUrl)
    this.failedCells.add(cellUrl)
    return !repeated
  }
}
