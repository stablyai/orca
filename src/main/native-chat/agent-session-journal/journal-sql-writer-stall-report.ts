import { startSpan } from '../../observability/tracer'
import type { JournalSqlRequest, JournalSqlTiming } from './journal-sql-protocol'
import { journalSqlTimingOp } from './journal-sql-writer-timing'

const WINDOW_MS = 30_000
const SLOW_MS = 1_000
const STALLED_MS = 5_000

export type JournalSqlPostedWrite = { postedAt: number; op: string | undefined }

type Window = {
  startedAt: number
  writes: number
  slow: number
  maxRoundTripMs: number
  maxWaitMs: number
  maxGateMs: number
  maxRunMs: number
  maxDepth: number
  maxBatch: number
  maxWalFrames: number
  walPinnedWrites: number
  slowestRunOp: string
}

/** Reports live stalls and aggregates slow or WAL-pinned acknowledgements. */
export class JournalSqlWriterStallReport {
  private window: Window
  private flushing: ReturnType<typeof setTimeout> | undefined
  private watching: ReturnType<typeof setTimeout> | undefined
  private pendingWrites = 0
  private lastStalledAt = -Infinity
  private lastTiming: JournalSqlTiming | undefined

  constructor(
    private readonly pending: ReadonlyMap<number, JournalSqlPostedWrite>,
    private readonly now: () => number = Date.now
  ) {
    this.window = this.open()
  }

  posted(command: JournalSqlRequest['command'], postedAt: number): string | undefined {
    const op =
      command.type === 'close' ||
      (command.type === 'maintenance' && command.operation.kind === 'projection-state')
        ? undefined
        : journalSqlTimingOp(command)
    if (op !== undefined && this.pendingWrites++ === 0) {
      this.watch(postedAt)
    }
    return op
  }

  settled(write: JournalSqlPostedWrite | undefined): void {
    if (write?.op !== undefined && --this.pendingWrites === 0) {
      this.stopWatching()
    }
  }

  private watch(postedAt: number): void {
    const dueAt = Math.max(postedAt + STALLED_MS, this.lastStalledAt + WINDOW_MS)
    this.watching = setTimeout(
      () => {
        this.watching = undefined
        const oldest = this.pending.values().find((write) => write.op !== undefined)
        if (!oldest) {
          return
        }
        const now = performance.now()
        const age = now - oldest.postedAt
        if (age >= STALLED_MS && now - this.lastStalledAt >= WINDOW_MS) {
          this.lastStalledAt = now
          startSpan('agentSession.journal-writer-stalled', {
            attributes: {
              kind: 'agent-session',
              'journal_writer.age_ms': Math.round(age),
              'journal_writer.op': oldest.op,
              'journal_writer.pending': this.pendingWrites,
              'journal_writer.wal_frames': this.lastTiming?.walFrames ?? 0,
              'journal_writer.wal_pinned': this.lastTiming?.walPinned ?? false
            }
          }).end()
        }
        this.watch(oldest.postedAt)
      },
      Math.max(1, Math.ceil(dueAt - performance.now()))
    )
    this.watching.unref()
  }

  stopWatching(): void {
    clearTimeout(this.watching)
    this.watching = undefined
  }

  record(roundTripMs: number, timing: JournalSqlTiming | undefined): void {
    const window = this.window
    window.writes++
    window.maxRoundTripMs = Math.max(window.maxRoundTripMs, roundTripMs)
    if (roundTripMs >= SLOW_MS) {
      window.slow++
    }
    if (timing) {
      this.lastTiming = timing
      window.maxWaitMs = Math.max(window.maxWaitMs, timing.waitMs)
      window.maxGateMs = Math.max(window.maxGateMs, timing.gateMs)
      if (timing.runMs > window.maxRunMs) {
        window.maxRunMs = timing.runMs
        window.slowestRunOp = timing.op
      }
      window.maxDepth = Math.max(window.maxDepth, timing.depth)
      window.maxBatch = Math.max(window.maxBatch, timing.batch)
      window.maxWalFrames = Math.max(window.maxWalFrames, timing.walFrames)
      if (timing.walPinned) {
        window.walPinnedWrites++
      }
    }
    if (this.now() - window.startedAt >= WINDOW_MS) {
      this.flush()
    } else if (!this.flushing && (window.slow > 0 || window.walPinnedWrites > 0)) {
      this.flushing = setTimeout(() => this.flush(), WINDOW_MS - (this.now() - window.startedAt))
      this.flushing.unref?.()
    }
  }

  private flush(): void {
    clearTimeout(this.flushing)
    this.flushing = undefined
    const window = this.window
    this.window = this.open()
    if (window.slow === 0 && window.walPinnedWrites === 0) {
      return
    }
    startSpan('agentSession.journal-writer-slow', {
      attributes: {
        kind: 'agent-session',
        'journal_writer.window_ms': this.now() - window.startedAt,
        'journal_writer.writes': window.writes,
        'journal_writer.slow': window.slow,
        'journal_writer.max_round_trip_ms': Math.round(window.maxRoundTripMs),
        'journal_writer.max_wait_ms': Math.round(window.maxWaitMs),
        'journal_writer.max_gate_ms': Math.round(window.maxGateMs),
        'journal_writer.max_run_ms': Math.round(window.maxRunMs),
        'journal_writer.slowest_run_op': window.slowestRunOp,
        'journal_writer.max_depth': window.maxDepth,
        'journal_writer.max_batch': window.maxBatch,
        'journal_writer.max_wal_frames': window.maxWalFrames,
        'journal_writer.wal_pinned_writes': window.walPinnedWrites
      }
    }).end()
  }

  private open(): Window {
    return {
      startedAt: this.now(),
      writes: 0,
      slow: 0,
      maxRoundTripMs: 0,
      maxWaitMs: 0,
      maxGateMs: 0,
      maxRunMs: 0,
      maxDepth: 0,
      maxBatch: 0,
      maxWalFrames: 0,
      walPinnedWrites: 0,
      slowestRunOp: ''
    }
  }
}
