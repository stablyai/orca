import type { OrchestrationDb } from '../db/orchestration-db'
import type { CompletionBatch } from '../db/dispatch-context/presentation-completion-source'
import { readFilePresentationCompletions } from '../db/reader-worker/presentation-completion-read'
import { readProjectionDebt } from './orchestration-projection-debt'
import type { PresentationDispatchIndex } from './presentation-dispatch-index'

const COMPLETION_REFRESH_DELAY_MS = 1_000
const COMPLETION_RETRY_DELAYS_MS = [1_000, 4_000, 16_000]
const COMPLETION_RETRY_COOLDOWN_MS = 5 * 60_000
const COMPLETION_QUEUE_DEADLINE_MS = 12_000

type CompletionRead = { version: unknown; zone: string; sequence: number }
type PendingRead = CompletionRead & { keys: Set<string>; replayOverflow: boolean; capacity: number }
type CompletionSnapshot = PendingRead & CompletionBatch & { refreshRevision: number }

export function completionTimeZone(): string {
  return `${process.env.TZ ?? ''}|${Intl.DateTimeFormat().resolvedOptions().timeZone}`
}

export class PresentationCompletionReader {
  private readonly lifetime = new AbortController()
  private now = -Infinity
  private sequence = 0
  private refreshRevision = 0
  private completionDirty = false
  private pending: PendingRead | undefined
  private ready: CompletionSnapshot | undefined
  private lastCompleted: CompletionRead | undefined
  private retryAfter = -Infinity
  private failures = 0
  private scheduledRead: ReturnType<typeof setTimeout> | undefined
  private stopWatchingTransaction: (() => void) | undefined
  private stopWatchingWrites: (() => void) | undefined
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
      this.stopWatchingWrites?.()
      this.lifetime.abort()
    })
  }

  private observeTime(now: number): void {
    if (now < this.now) {
      this.sequence++
      this.completionDirty = true
    }
    this.now = now
  }

  snapshotDuringTransaction(now: number): CompletionSnapshot | undefined {
    this.observeTime(now)
    const version = this.db.db.pragma('data_version', { simple: true })
    const zone = completionTimeZone()
    if (!this.matchesRead(this.ready ?? this.lastCompleted, version, zone)) {
      this.completionDirty = true
      this.scheduleCompletionRead()
    }
    const ready = this.ready
    return ready?.sequence === this.sequence && ready.zone === zone && !ready.replayOverflow
      ? ready
      : undefined
  }

  private matchesRead(read: CompletionRead | undefined, version: unknown, zone: string): boolean {
    return read?.sequence === this.sequence && read.version === version && read.zone === zone
  }

  takeSnapshot(
    now: number,
    zone: string,
    rebuild: boolean,
    dirty: readonly string[]
  ): CompletionSnapshot | undefined {
    this.observeTime(now)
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
    if (ready?.replayOverflow && ready.refreshRevision < this.refreshRevision) {
      this.completionDirty = true
      this.completionFingerprint = undefined
      this.retryAfter = performance.now() + COMPLETION_REFRESH_DELAY_MS
      return undefined
    }
    return ready?.sequence === this.sequence && ready.zone === zone ? ready : undefined
  }

  refresh(
    { version, queued, rebuild }: ReturnType<typeof readProjectionDebt>,
    zone: string,
    cold: boolean,
    ready: CompletionSnapshot | undefined
  ): void {
    this.refreshRevision += queued || rebuild ? 1 : 0
    if (ready) {
      this.lastCompleted = { version: ready.version, zone: ready.zone, sequence: ready.sequence }
      this.completionFingerprint = ready.replayOverflow ? undefined : ready.fingerprint
    }
    this.completionDirty =
      (!ready && (this.completionDirty || cold)) ||
      !this.matchesRead(this.lastCompleted, version, zone) ||
      rebuild ||
      Boolean(ready?.replayOverflow)
    if (this.completionDirty) {
      if (ready) {
        this.retryAfter = performance.now() + COMPLETION_REFRESH_DELAY_MS
      }
      this.requestCompletionRead(version, zone)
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

  private scheduleCompletionRead(retry = false): void {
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
          this.waitForWriter(retry)
          return
        }
        this.ensureTracking()
        const { version } = readProjectionDebt(this.db)
        this.requestCompletionRead(version, completionTimeZone(), retry)
      } catch {
        this.retryCompletionRead()
      }
    }, delay)
    this.scheduledRead.unref?.()
  }

  private waitForWriter(retry: boolean): void {
    const resume = () => {
      this.stopWatchingTransaction?.()
      this.stopWatchingTransaction = undefined
      clearTimeout(this.scheduledRead)
      this.scheduledRead = undefined
      if (!this.lifetime.signal.aborted && this.completionDirty) {
        this.scheduleCompletionRead(retry)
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

  private requestCompletionRead(version: unknown, zone: string, retry = false): void {
    const lifetime = this.lifetime.signal
    if (lifetime.aborted || this.pending || this.scheduledRead || this.stopWatchingTransaction) {
      return
    }
    if (performance.now() < this.retryAfter) {
      this.completionDirty = true
      this.scheduleCompletionRead(retry)
      return
    }
    const pending = {
      version,
      zone,
      sequence: this.sequence,
      refreshRevision: this.refreshRevision,
      keys: new Set<string>(),
      replayOverflow: false,
      capacity: Math.max(64, this.candidates.size)
    }
    this.pending = pending
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(COMPLETION_QUEUE_DEADLINE_MS)])
    void readFilePresentationCompletions(this.db, this.now, signal).then(
      ({ rows, fingerprint }) => {
        this.pending = undefined
        if (lifetime.aborted) {
          return
        }
        this.failures = 0
        this.retryAfter = -Infinity
        this.stopWatchingWrites?.()
        this.stopWatchingWrites = undefined
        if (pending.sequence !== this.sequence) {
          this.scheduleCompletionRead()
          return
        }
        const previousFingerprint = this.ready?.fingerprint ?? this.completionFingerprint
        this.ready = { ...pending, rows, fingerprint }
        this.onResult()
        if (
          previousFingerprint !== fingerprint ||
          pending.replayOverflow ||
          (this.lastCompleted && this.lastCompleted.sequence !== pending.sequence)
        ) {
          this.revision++
          this.db.presentationCompletionsChanged?.()
          this.db.crewChanges.notify(new Set(['presentation-completions']))
        }
      },
      () => {
        this.pending = undefined
        if (!lifetime.aborted) {
          this.retryCompletionRead()
        }
      }
    )
  }

  private retryCompletionRead(): void {
    this.completionDirty = true
    const delay = COMPLETION_RETRY_DELAYS_MS[this.failures]
    this.retryAfter = performance.now() + (delay ?? COMPLETION_RETRY_COOLDOWN_MS)
    if (this.failures <= COMPLETION_RETRY_DELAYS_MS.length) {
      this.failures++
      this.scheduleCompletionRead(true)
    } else {
      this.stopWatchingWrites ??= this.db.crewChanges.subscribeWithIdle(
        () => this.scheduleCompletionRead(true),
        () => true
      )
    }
  }
}
