import { onRestoreShown } from '../../../providers/pty/restore-priority'
import { historyDepthRows, isDeepHistory } from '../../history/restoration/terminal-history-depth'
import type { CheckpointNeeds } from './daemon-checkpoint-needs'
import type { PendingOutputRecord } from '../../protocol/daemon-rpc-contract'

// A write that hangs must not stop the full saves of every other deep terminal.
const MAX_HOLD_MS = 30_000
const WRAP_COLUMNS = 80

type Waiter = { first: boolean; grant: () => void }

/** Lets one save deeper than the default scrollback run at a time: each can take 100 MB and block for 100 ms. */
export class DeepSaveSlot {
  private readonly waiting: Waiter[] = []
  private taken = false

  constructor(private readonly savedRows: CheckpointNeeds['savedRows']) {}

  isDeep(sessionId: string): boolean {
    return (
      isDeepHistory(historyDepthRows()) && isDeepHistory(this.savedRows.get(sessionId) ?? Infinity)
    )
  }

  noteAppended(sessionId: string, records: readonly PendingOutputRecord[]): void {
    const rows = this.savedRows.get(sessionId)
    if (rows === undefined || isDeepHistory(rows) || !isDeepHistory(historyDepthRows())) {
      return
    }
    this.savedRows.set(sessionId, rows + countRows(records))
  }

  isBusyFor(sessionId: string): boolean {
    return this.taken && this.isDeep(sessionId)
  }

  tryTake(): (() => void) | null {
    return this.taken ? null : this.hold()
  }

  /** `first` goes before others that wait; so does a terminal the user opens meanwhile. */
  async take(sessionId: string, first: boolean): Promise<() => void> {
    if (!this.taken) {
      return this.hold()
    }
    return await new Promise((resolve) => {
      const waiter: Waiter = {
        first,
        grant: () => {
          stopWatching()
          resolve(this.hold())
        }
      }
      const stopWatching = onRestoreShown(sessionId, () => {
        waiter.first = true
      })
      this.waiting.push(waiter)
    })
  }

  private hold(): () => void {
    this.taken = true
    let held = true
    const release = (): void => {
      if (!held) {
        return
      }
      held = false
      clearTimeout(expiry)
      this.taken = false
      const next = this.waiting.findIndex((waiter) => waiter.first)
      this.waiting.splice(Math.max(next, 0), 1)[0]?.grant()
    }
    const expiry = setTimeout(release, MAX_HOLD_MS)
    expiry.unref?.()
    return release
  }
}

/** Rather too many: that only makes a save wait, while too few would let it run beside others. */
function countRows(records: readonly PendingOutputRecord[]): number {
  let rows = 0
  for (const record of records) {
    if (record.kind === 'output') {
      rows += Math.floor(record.data.length / WRAP_COLUMNS)
      for (let at = record.data.indexOf('\n'); at !== -1; at = record.data.indexOf('\n', at + 1)) {
        rows += 1
      }
    }
  }
  return rows
}
