import { crashReporter } from 'electron'
import type { JournalReaderRunningRequest } from '../native-chat/agent-session-journal/sql-reader/journal-sql-reader-requests'

/** Electron truncates crash annotation values past this many bytes. */
const ANNOTATION_MAX_LENGTH = 127
const READER_ANNOTATION_FLUSH_MS = 1_000
const READER_ANNOTATION_SLOW_MS = 500

export type ReaderAnnotationSink = {
  addExtraParameter: (key: string, value: string) => void
  removeExtraParameter: (key: string) => void
}

function formatReaderAnnotation(request: JournalReaderRunningRequest): string {
  return (
    `${request.operation} chat=${request.chat ?? '-'} queued=${request.queued} ` +
    `tid=${request.threadId ?? '-'} at=${new Date(request.startedAt).toISOString()}`
  ).slice(0, ANNOTATION_MAX_LENGTH)
}

/** Keeps running reader requests in memory; flushes crash-reporter annotations on a 1 s timer or when a read runs > 500 ms. */
export class ReaderRequestAnnotator {
  private readonly latest = new Map<number, JournalReaderRunningRequest | null>()
  private readonly written = new Map<number, string | null>()
  private readonly writtenRequest = new Map<number, JournalReaderRunningRequest | null>()
  private lastFlushedAt: number | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private timerAt: number | undefined

  constructor(
    private readonly sink: ReaderAnnotationSink = crashReporter,
    private readonly now: () => number = Date.now
  ) {}

  record(reader: number, request: JournalReaderRunningRequest | null): void {
    this.latest.set(reader, request)
    if (request === null) {
      if ((this.written.get(reader) ?? null) === null) {
        return
      }
      // Clear published annotations immediately on finish so a crash is never blamed on a completed read.
      this.writeSlot(reader, null)
      if (this.isIdle()) {
        this.dispose()
        this.lastFlushedAt = undefined
      }
      return
    }
    const currentTime = this.now()
    this.lastFlushedAt ??= currentTime
    const slowDeadline = request.startedAt + READER_ANNOTATION_SLOW_MS
    if (slowDeadline <= currentTime) {
      this.writeSlot(reader, request)
      if (!this.timer) {
        this.arm(currentTime, READER_ANNOTATION_FLUSH_MS)
      }
      return
    }
    if (!this.timer || (this.timerAt !== undefined && slowDeadline < this.timerAt)) {
      this.arm(currentTime, slowDeadline - currentTime)
    }
  }

  dispose(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.timerAt = undefined
  }

  private isIdle(): boolean {
    for (const [reader, request] of this.latest) {
      if (request !== null || (this.written.get(reader) ?? null) !== null) {
        return false
      }
    }
    return true
  }

  private arm(currentTime: number, delayMs: number): void {
    const clamped = Math.max(1, delayMs)
    clearTimeout(this.timer)
    this.timerAt = currentTime + clamped
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.timerAt = undefined
      this.tick()
    }, clamped)
    this.timer.unref?.()
  }

  private tick(): void {
    const currentTime = this.now()
    const periodicDue =
      this.lastFlushedAt === undefined ||
      currentTime - this.lastFlushedAt >= READER_ANNOTATION_FLUSH_MS
    let nextDelay = Infinity
    let anyPending = false
    for (const [reader, request] of this.latest) {
      const slow = request !== null && currentTime - request.startedAt >= READER_ANNOTATION_SLOW_MS
      if (periodicDue || slow) {
        this.writeSlot(reader, request)
      }
      const writtenValue = this.written.get(reader) ?? null
      if (request !== null) {
        anyPending = true
        if (!slow && this.writtenRequest.get(reader) !== request) {
          const untilSlow = request.startedAt + READER_ANNOTATION_SLOW_MS - currentTime
          if (untilSlow < nextDelay) {
            nextDelay = untilSlow
          }
        }
      } else if (writtenValue !== null) {
        anyPending = true
      }
    }
    if (periodicDue) {
      this.lastFlushedAt = currentTime
    }
    if (!anyPending) {
      this.lastFlushedAt = undefined
      return
    }
    const untilPeriodic =
      (this.lastFlushedAt ?? currentTime) + READER_ANNOTATION_FLUSH_MS - currentTime
    this.arm(currentTime, Math.min(nextDelay, untilPeriodic))
  }

  private writeSlot(reader: number, request: JournalReaderRunningRequest | null): void {
    if (this.writtenRequest.get(reader) === request) {
      return
    }
    const nextValue = request ? formatReaderAnnotation(request) : null
    if ((this.written.get(reader) ?? null) === nextValue) {
      this.writtenRequest.set(reader, request)
      return
    }
    const key = `orca-reader-${reader}`
    try {
      if (nextValue !== null) {
        this.sink.addExtraParameter(key, nextValue)
      } else {
        this.sink.removeExtraParameter(key)
      }
      this.written.set(reader, nextValue)
      this.writtenRequest.set(reader, request)
    } catch {
      // Crash reporting may be off; diagnostics only.
    }
  }
}
