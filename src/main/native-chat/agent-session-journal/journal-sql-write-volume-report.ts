import { hasActiveTraceSink, startSpan } from '../../observability/tracer'
import type { JournalSqlTiming } from './journal-sql-protocol'

const WINDOW_MS = 60_000
// Every window of the first half hour after launch, when resumed chats and catch-up write most.
const LAUNCH_MS = 30 * 60_000
// Afterwards only heavy windows: about 100 MiB of WAL in a minute.
const HEAVY_FRAMES = 25_600
const FRAME_BYTES = 4096 + 24
const TOP_OPS = 6

type Op = { frames: number; writes: number }

/** WAL frames the chat store's writer appended per operation kind, one span per minute window. */
export class JournalSqlWriteVolumeReport {
  private ops = new Map<string, Op>()
  private readonly openedAt: number
  private startedAt: number
  private windows = 0
  private flushing: ReturnType<typeof setTimeout> | undefined
  private disposed = false

  constructor(private readonly now: () => number = Date.now) {
    this.openedAt = this.startedAt = now()
  }

  record(timing: JournalSqlTiming): void {
    // With no trace sink (diagnostics off) or after close, nothing would be reported.
    if (this.disposed || !hasActiveTraceSink()) {
      return
    }
    if (this.now() - this.startedAt >= WINDOW_MS) {
      this.flush()
    }
    const op = this.ops.get(timing.op) ?? { frames: 0, writes: 0 }
    // A batch shares one transaction; each write is charged an equal part of its frames.
    op.frames += timing.addedFrames / Math.max(1, timing.batch)
    op.writes++
    this.ops.set(timing.op, op)
    // After launch a window closes on the next write, so idle maintenance arms no timer.
    if (!this.flushing && this.startedAt - this.openedAt < LAUNCH_MS) {
      // The window's last write may be the burst's last, so report without waiting for another.
      this.flushing = setTimeout(
        () => this.flush(),
        Math.max(0, WINDOW_MS - (this.now() - this.startedAt))
      )
      this.flushing.unref?.()
    }
  }

  /** Reports the last partial window, so a burst right before quit or relaunch isn't lost. */
  dispose(): void {
    this.flush()
    this.disposed = true
  }

  private flush(): void {
    clearTimeout(this.flushing)
    this.flushing = undefined
    const ops = this.ops
    const windowMs = this.now() - this.startedAt
    const launch = this.startedAt - this.openedAt < LAUNCH_MS
    this.ops = new Map()
    this.startedAt = this.now()
    this.windows++
    let frames = 0
    let writes = 0
    for (const op of ops.values()) {
      frames += op.frames
      writes += op.writes
    }
    if (writes === 0 || (!launch && frames < HEAVY_FRAMES)) {
      return
    }
    const top = [...ops.entries()]
      .sort((a, b) => b[1].frames - a[1].frames)
      .slice(0, TOP_OPS)
      .map(([name, op]) => `${name}:${Math.round(op.frames)}/${op.writes}`)
      .join(',')
    startSpan('agentSession.journal-write-volume', {
      attributes: {
        kind: 'agent-session',
        'journal_write.window': this.windows,
        'journal_write.window_ms': windowMs,
        'journal_write.writes': writes,
        'journal_write.frames': Math.round(frames),
        'journal_write.wal_mib': Math.round((frames * FRAME_BYTES) / 2 ** 20),
        // op:frames/writes for the heaviest operation kinds.
        'journal_write.top_ops': top
      }
    }).end()
  }
}
