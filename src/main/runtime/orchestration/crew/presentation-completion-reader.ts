import type { OrchestrationDb } from '../db/orchestration-db'
import type { PresentationDispatchCandidate } from '../db/dispatch-context/presentation-completion-source'
import { readFilePresentationCompletions } from '../db/reader-worker/presentation-completion-read'
import { readProjectionDebt } from './orchestration-projection-debt'
import type { PresentationDispatchIndex } from './presentation-dispatch-index'

const COMPLETION_REFRESH_DELAY_MS = 1_000
const COMPLETION_RETRY_DELAYS_MS = [1_000, 4_000, 16_000]
const COMPLETION_RETRY_COOLDOWN_MS = 5 * 60_000
const COMPLETION_QUEUE_DEADLINE_MS = 12_000

type CompletionRead = { version: unknown; zone: string; now: number }
type PendingRead = CompletionRead & { keys: Set<string>; replayOverflow: boolean; capacity: number }
type CompletionSnapshot = PendingRead & {
  rows: PresentationDispatchCandidate[]
  fingerprint: string
}

export function presentationTimeZone(): string {
  return `${process.env.TZ ?? ''}|${Intl.DateTimeFormat().resolvedOptions().timeZone}`
}

export class PresentationCompletionReader {
  private readonly lifetime = new AbortController()
  private completionDirty = false
  private pending: PendingRead | undefined
  private ready: CompletionSnapshot | undefined
  private lastCompleted: CompletionRead | undefined
  private retryAfter = -Infinity
  private failures = 0
  private scheduledRead: ReturnType<typeof setTimeout> | undefined
  private stopWatchingTransaction: (() => void) | undefined
  private completionFingerprint: string | undefined = ''
  revision = 0

  constructor(
    private readonly db: OrchestrationDb,
    private readonly candidates: PresentationDispatchIndex,
    private readonly ensureTracking: () => void,
    private readonly onResult: () => void
  ) {
    db.onClose(() => {
      this.ready = this.lastCompleted = undefined
      clearTimeout(this.scheduledRead)
      this.stopWatchingTransaction?.()
      this.lifetime.abort()
    })
  }

  rowsDuringTransaction(now: number): PresentationDispatchCandidate[] {
    const version = this.db.db.pragma('data_version', { simple: true })
    const published = this.ready ?? this.lastCompleted
    if (
      !published ||
      published.version !== version ||
      published.zone !== presentationTimeZone() ||
      now < published.now
    ) {
      this.completionDirty = true
      this.scheduleCompletionRead(now)
    }
    return this.ready?.rows ?? [...this.candidates.rows()]
  }

  takeSnapshot(rebuild: boolean, dirty: readonly string[]): CompletionSnapshot | undefined {
    const pending = this.pending ?? this.ready
    if (pending) {
      // Record keyed writes before retiring debt. Overflow schedules a second read.
      pending.replayOverflow ||= rebuild
      for (const key of dirty) {
        if (!pending.replayOverflow && key.startsWith('candidate:')) {
          pending.keys.add(key)
          pending.replayOverflow = pending.keys.size > pending.capacity
        }
      }
    }
    const ready = this.ready
    this.ready = undefined
    return ready
  }

  recordInstalled(snapshot: CompletionSnapshot): void {
    this.lastCompleted = { version: snapshot.version, now: snapshot.now, zone: snapshot.zone }
    this.completionFingerprint = snapshot.replayOverflow ? undefined : snapshot.fingerprint
  }

  refresh(
    version: unknown,
    zone: string,
    now: number,
    cold: boolean,
    rebuild: boolean,
    ready: CompletionSnapshot | undefined,
    usable: boolean
  ): void {
    const completed = this.lastCompleted
    this.completionDirty =
      (!usable && (this.completionDirty || cold)) ||
      !completed ||
      completed.version !== version ||
      completed.zone !== zone ||
      now < completed.now ||
      rebuild ||
      Boolean(usable && ready?.replayOverflow)
    if (this.completionDirty) {
      if (ready) {
        this.retryAfter = performance.now() + COMPLETION_REFRESH_DELAY_MS
      }
      this.requestCompletionRead({ version, zone, now })
    }
  }

  hasUnreadChanges(): boolean {
    return (
      Boolean(this.ready) ||
      (this.completionDirty &&
        !this.pending &&
        !this.scheduledRead &&
        !this.stopWatchingTransaction &&
        performance.now() >= this.retryAfter)
    )
  }

  private scheduleCompletionRead(now: number, retry = false): void {
    if (this.pending || this.scheduledRead || this.stopWatchingTransaction) {
      return
    }
    const delay = Math.max(0, Math.ceil(this.retryAfter - performance.now()))
    if (this.failures && !retry && delay > 0) {
      return
    }
    this.scheduledRead = setTimeout(() => {
      this.scheduledRead = undefined
      if (this.lifetime.signal.aborted || !this.completionDirty) {
        return
      }
      try {
        if (this.db.db.isTransaction) {
          this.waitForWriter(now, retry)
          return
        }
        this.ensureTracking()
        const { version } = readProjectionDebt(this.db)
        this.requestCompletionRead({ version, zone: presentationTimeZone(), now }, retry)
      } catch {
        this.retryCompletionRead(now)
      }
    }, delay)
    this.scheduledRead.unref?.()
  }

  private waitForWriter(now: number, retry: boolean): void {
    const resume = () => {
      this.stopWatchingTransaction?.()
      this.stopWatchingTransaction = undefined
      clearTimeout(this.scheduledRead)
      this.scheduledRead = undefined
      if (!this.lifetime.signal.aborted && this.completionDirty) {
        this.scheduleCompletionRead(now, retry)
      }
    }
    this.stopWatchingTransaction = this.db.db.onTransactionEnd(resume)
    this.scheduledRead = setTimeout(() => {
      this.scheduledRead = undefined
      if (!this.db.db.isTransaction) {
        resume()
      }
      // A long transaction retains its one-shot commit wake after the sweep.
    }, COMPLETION_QUEUE_DEADLINE_MS)
    this.scheduledRead.unref?.()
  }

  private requestCompletionRead(read: CompletionRead, retry = false): void {
    const lifetime = this.lifetime.signal
    if (lifetime.aborted || this.pending || this.scheduledRead || this.stopWatchingTransaction) {
      return
    }
    if (performance.now() < this.retryAfter) {
      this.completionDirty = true
      this.scheduleCompletionRead(read.now, retry)
      return
    }
    const pending = {
      ...read,
      keys: new Set<string>(),
      replayOverflow: false,
      capacity: Math.max(64, this.candidates.size)
    }
    this.pending = pending
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(COMPLETION_QUEUE_DEADLINE_MS)])
    void readFilePresentationCompletions(this.db, read.now, signal).then(
      ({ rows, fingerprint }) => {
        this.pending = undefined
        if (lifetime.aborted) {
          return
        }
        this.failures = 0
        this.retryAfter = -Infinity
        const previousFingerprint = this.ready?.fingerprint ?? this.completionFingerprint
        this.ready = { ...pending, rows, fingerprint }
        this.onResult()
        if (previousFingerprint !== fingerprint || pending.replayOverflow) {
          this.revision++
          this.db.presentationCompletionsChanged?.()
          this.db.crewChanges.notify(new Set(['presentation-completions']))
        }
      },
      () => {
        this.pending = undefined
        if (!lifetime.aborted) {
          this.retryCompletionRead(read.now)
        }
      }
    )
  }

  private retryCompletionRead(now: number): void {
    this.completionDirty = true
    const delay = COMPLETION_RETRY_DELAYS_MS[this.failures]
    this.failures = Math.min(this.failures + 1, COMPLETION_RETRY_DELAYS_MS.length)
    this.retryAfter = performance.now() + (delay ?? COMPLETION_RETRY_COOLDOWN_MS)
    if (delay !== undefined) {
      this.scheduleCompletionRead(now, true)
    }
  }
}
