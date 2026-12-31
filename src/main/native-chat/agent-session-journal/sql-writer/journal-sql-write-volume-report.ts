import { hasActiveTraceSink, startSpan } from '../../../observability/tracer'
import type { JournalSqlWriteVolume } from './journal-sql-protocol'

const WINDOW_MS = 30_000
const LAUNCH_MS = 30 * 60_000
const HEAVY_BYTES = 64 * 1024 * 1024

type WriteVolume = JournalSqlWriteVolume & { writes: number }

export function createJournalSqlWriteVolumeReport(): JournalSqlWriteVolumeReport | undefined {
  return hasActiveTraceSink() ? new JournalSqlWriteVolumeReport() : undefined
}

export class JournalSqlWriteVolumeReport {
  private window:
    | {
        startedAt: number
        timer: ReturnType<typeof setTimeout>
        operations: Map<string, WriteVolume>
      }
    | undefined

  record(op: string | undefined, volume: JournalSqlWriteVolume | undefined): void {
    if (op === undefined || volume === undefined) {
      return
    }
    const now = performance.now()
    if (this.window && now - this.window.startedAt >= WINDOW_MS) {
      this.flush()
    }
    if (!this.window) {
      const timer = setTimeout(() => this.flush(), WINDOW_MS)
      timer.unref()
      this.window = { timer, startedAt: now, operations: new Map() }
    }
    const operations = this.window.operations
    const total = operations.get(op)
    if (total) {
      total.rows += volume.rows
      total.boundBytes += volume.boundBytes
      total.writes++
    } else {
      operations.set(op, { ...volume, writes: 1 })
    }
  }

  flush(): void {
    const window = this.window
    if (!window) {
      return
    }
    this.window = undefined
    clearTimeout(window.timer)
    let rows = 0
    let boundBytes = 0
    let writes = 0
    for (const volume of window.operations.values()) {
      rows += volume.rows
      boundBytes += volume.boundBytes
      writes += volume.writes
    }
    if (window.startedAt < LAUNCH_MS || boundBytes >= HEAVY_BYTES) {
      startSpan('agentSession.journal-writer-volume', {
        attributes: {
          kind: 'agent-session',
          'journal_write.window_ms': Math.round(performance.now() - window.startedAt),
          'journal_write.writes': writes,
          'journal_write.rows': rows,
          'journal_write.bound_bytes': boundBytes,
          'journal_write.operations': Object.fromEntries(window.operations)
        }
      }).end()
    }
  }
}
