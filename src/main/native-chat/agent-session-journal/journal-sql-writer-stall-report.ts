import { startSpan } from '../../observability/tracer'
import type { JournalSqlTiming } from './journal-sql-protocol'

const WINDOW_MS = 30_000
const SLOW_MS = 1_000
// Write volume is reported for every window of the first half hour after launch, then only heavy ones.
const LAUNCH_MS = 30 * 60_000
const HEAVY_BYTES = 64 * 1024 * 1024
const TOP_OPS = 6

type OpVolume = { rows: number; bytes: number; writes: number }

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
  slowestRunOp: string
  rows: number
  bytes: number
  ops: Map<string, OpVolume>
}

/** One span per window in which a writer acknowledgement took over a second, naming where it waited,
 *  and one per window that wrote enough to matter, naming which operations wrote it. */
export class JournalSqlWriterStallReport {
  private window: Window
  private flushing: ReturnType<typeof setTimeout> | undefined
  private readonly openedAt: number

  constructor(private readonly now: () => number = Date.now) {
    this.openedAt = now()
    this.window = this.open()
  }

  record(roundTripMs: number, timing: JournalSqlTiming | undefined): void {
    const window = this.window
    window.writes++
    window.maxRoundTripMs = Math.max(window.maxRoundTripMs, roundTripMs)
    if (roundTripMs >= SLOW_MS && window.slow++ === 0) {
      // A stall can be the window's last acknowledgement, so report it without waiting for another.
      this.flushing = setTimeout(
        () => this.flush(),
        Math.max(0, WINDOW_MS - (this.now() - window.startedAt))
      )
      this.flushing.unref?.()
    }
    if (timing) {
      window.maxWaitMs = Math.max(window.maxWaitMs, timing.waitMs)
      window.maxGateMs = Math.max(window.maxGateMs, timing.gateMs)
      if (timing.runMs > window.maxRunMs) {
        window.maxRunMs = timing.runMs
        window.slowestRunOp = timing.op
      }
      window.maxDepth = Math.max(window.maxDepth, timing.depth)
      window.maxBatch = Math.max(window.maxBatch, timing.batch)
      window.maxWalFrames = Math.max(window.maxWalFrames, timing.walFrames)
      if (timing.rows > 0) {
        // A batch shares one transaction; each write is charged an equal part of it.
        const share = Math.max(1, timing.batch)
        const op = window.ops.get(timing.op) ?? { rows: 0, bytes: 0, writes: 0 }
        op.rows += timing.rows / share
        op.bytes += timing.bytes / share
        op.writes++
        window.ops.set(timing.op, op)
        window.rows += timing.rows / share
        window.bytes += timing.bytes / share
      }
    }
    if (this.now() - window.startedAt >= WINDOW_MS) {
      this.flush()
    }
  }

  /** Reports the last window once the writer has exited, so a burst right before quit isn't lost. */
  dispose(): void {
    this.flush()
  }

  private flush(): void {
    clearTimeout(this.flushing)
    this.flushing = undefined
    const window = this.window
    this.window = this.open()
    const launch = window.startedAt - this.openedAt < LAUNCH_MS
    const heavy = window.bytes >= HEAVY_BYTES || (launch && window.rows > 0)
    if (window.slow === 0 && !heavy) {
      return
    }
    const top = [...window.ops.entries()]
      .sort((a, b) => b[1].bytes - a[1].bytes)
      .slice(0, TOP_OPS)
      .map(([name, op]) => `${name}:${Math.round(op.rows)}r/${Math.round(op.bytes)}b/${op.writes}w`)
      .join(',')
    startSpan(
      window.slow > 0 ? 'agentSession.journal-writer-slow' : 'agentSession.journal-writer-volume',
      {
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
          'journal_writer.rows': Math.round(window.rows),
          'journal_writer.bytes': Math.round(window.bytes),
          // op:rows r/bytes b/writes w for the operation kinds that wrote the most.
          'journal_writer.top_ops': top
        }
      }
    ).end()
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
      slowestRunOp: '',
      rows: 0,
      bytes: 0,
      ops: new Map()
    }
  }
}
