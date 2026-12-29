import { statSync } from 'node:fs'
import { setTimeout } from 'node:timers/promises'
import { JOURNAL_SIZE_LIMIT_BYTES } from '../database/journal-database'

const WAL_GAP_STEP_MS = 10
const WAL_GAP_MAX_MS = 1000
const WAL_GAP_COOLDOWN_MS = 10_000

/** Pauses a reader briefly when the WAL is oversized so checkpoint TRUNCATE can catch a reader gap. */
export class JournalSqlReaderWalGap {
  private retryAfter = 0
  private readonly walPath: string
  private readonly limitBytes: number
  private readonly maxWaitMs: number
  private readonly stepMs: number
  private readonly cooldownMs: number

  constructor(
    dbPath: string,
    options: { limitBytes?: number; maxWaitMs?: number; stepMs?: number; cooldownMs?: number } = {}
  ) {
    this.walPath = `${dbPath}-wal`
    this.limitBytes = options.limitBytes ?? JOURNAL_SIZE_LIMIT_BYTES
    this.maxWaitMs = options.maxWaitMs ?? WAL_GAP_MAX_MS
    this.stepMs = options.stepMs ?? WAL_GAP_STEP_MS
    this.cooldownMs = options.cooldownMs ?? WAL_GAP_COOLDOWN_MS
  }

  async wait(): Promise<number> {
    if (!this.oversized()) {
      this.retryAfter = 0
      return 0
    }
    const now = performance.now()
    if (now < this.retryAfter) {
      return 0
    }
    while (performance.now() - now < this.maxWaitMs) {
      await setTimeout(this.stepMs)
      if (!this.oversized()) {
        this.retryAfter = 0
        return performance.now() - now
      }
    }
    const doneAt = performance.now()
    this.retryAfter = doneAt + this.cooldownMs
    return doneAt - now
  }

  private oversized(): boolean {
    try {
      return statSync(this.walPath).size > this.limitBytes
    } catch {
      return false
    }
  }
}
