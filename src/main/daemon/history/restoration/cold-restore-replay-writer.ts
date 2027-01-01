import type { HeadlessEmulator } from '../../emulation/headless-emulator'

const REPLAY_CHARS_PER_TURN = 64 * 1024
const REPLAY_OPERATIONS_PER_TURN = 1024
// A resize reflows the whole scrollback (milliseconds each), so counts alone held orcad's loop for seconds (#62441).
const REPLAY_BUSY_MS_PER_TURN = 16
const SLOW_REPLAY_REPORT_MS = 1_000

export class ColdRestoreReplayWriter {
  private chars = 0
  private operations = 0
  // Only time spent in the emulator counts, so a caller's own awaits never force an early yield.
  private busyMs = 0
  private readonly startedAt = performance.now()
  private totalChars = 0
  private totalBytes = 0
  private totalOperations = 0
  private resizes = 0

  constructor(
    private readonly emulator: HeadlessEmulator,
    private readonly beforeTurn?: () => Promise<void>
  ) {}

  get replayedBytes(): number {
    return this.totalBytes
  }

  async write(data: string): Promise<boolean> {
    let offset = 0
    while (offset < data.length) {
      const pendingYield = this.takeBudgetYield()
      if (pendingYield) {
        await pendingYield
      }
      const remainingBudget = REPLAY_CHARS_PER_TURN - this.chars
      let end = Math.min(data.length, offset + remainingBudget)
      // Keep UTF-16 surrogate pairs together across xterm replay slices.
      const leftCodeUnit = data.charCodeAt(end - 1)
      const rightCodeUnit = data.charCodeAt(end)
      const splitsSurrogatePair =
        end < data.length &&
        leftCodeUnit >= 0xd800 &&
        leftCodeUnit <= 0xdbff &&
        rightCodeUnit >= 0xdc00 &&
        rightCodeUnit <= 0xdfff
      if (splitsSurrogatePair) {
        end += end === offset + 1 ? 1 : -1
      }
      const started = performance.now()
      const slice = data.slice(offset, end)
      const written = this.emulator.writeSync(slice)
      this.totalBytes += Buffer.byteLength(slice)
      this.countOperation(started, end - offset)
      if (!written) {
        return false
      }
      offset = end
    }
    return true
  }

  async resize(cols: number, rows: number): Promise<void> {
    const pendingYield = this.takeBudgetYield()
    if (pendingYield) {
      await pendingYield
    }
    const started = performance.now()
    this.emulator.resize(cols, rows)
    this.resizes += 1
    this.countOperation(started, 0)
  }

  async clearScrollback(): Promise<void> {
    const pendingYield = this.takeBudgetYield()
    if (pendingYield) {
      await pendingYield
    }
    const started = performance.now()
    this.emulator.clearScrollback()
    this.countOperation(started, 0)
  }

  /** One orcad.log line when a replay ran long enough to explain a stall; counters only. */
  reportIfSlow(sessionId: string): void {
    const elapsedMs = performance.now() - this.startedAt
    if (elapsedMs < SLOW_REPLAY_REPORT_MS) {
      return
    }
    console.warn(
      `[history] slow history replay: ${Math.round(elapsedMs)}ms, ${this.totalOperations} ops, ` +
        `${this.resizes} resizes, ${this.totalChars} chars:`,
      sessionId
    )
  }

  private countOperation(started: number, chars: number): void {
    this.busyMs += performance.now() - started
    this.chars += chars
    this.totalChars += chars
    this.operations += 1
    this.totalOperations += 1
  }

  private takeBudgetYield(): Promise<void> | null {
    if (
      this.chars < REPLAY_CHARS_PER_TURN &&
      this.operations < REPLAY_OPERATIONS_PER_TURN &&
      this.busyMs < REPLAY_BUSY_MS_PER_TURN
    ) {
      return null
    }
    return this.nextTurn()
  }

  private async nextTurn(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve))
    await this.beforeTurn?.()
    this.chars = 0
    this.operations = 0
    this.busyMs = 0
  }
}
