import { statSync } from 'node:fs'
import { setTimeout } from 'node:timers/promises'
import { JOURNAL_SIZE_LIMIT_BYTES } from './database/journal-database'

const WAL_GAP_STEP_MS = 10
const WAL_GAP_MAX_MS = 1000

/** Pauses a reader briefly when the WAL is oversized so checkpoint TRUNCATE can catch a reader gap. */
export class JournalSqlReaderWalGap {
  private starved = false
  private readonly walPath: string
  private readonly limitBytes: number
  private readonly maxWaitMs: number
  private readonly stepMs: number

  constructor(
    dbPath: string,
    options: { limitBytes?: number; maxWaitMs?: number; stepMs?: number } = {}
  ) {
    this.walPath = `${dbPath}-wal`
    this.limitBytes = options.limitBytes ?? JOURNAL_SIZE_LIMIT_BYTES
    this.maxWaitMs = options.maxWaitMs ?? WAL_GAP_MAX_MS
    this.stepMs = options.stepMs ?? WAL_GAP_STEP_MS
  }

  async wait(): Promise<number> {
    if (!this.oversized()) {
      this.starved = false
      return 0
    }
    if (this.starved) {
      return 0
    }
    const startedAt = performance.now()
    while (performance.now() - startedAt < this.maxWaitMs) {
      await setTimeout(this.stepMs)
      if (!this.oversized()) {
        return performance.now() - startedAt
      }
    }
    this.starved = true
    return performance.now() - startedAt
  }

  private oversized(): boolean {
    try {
      return statSync(this.walPath).size > this.limitBytes
    } catch {
      return false
    }
  }
}
