// Activity's marks are written whole, so an echo of an older write would put back marks a newer write changed.
import type { BotItemActivityMark } from '../../../../../shared/bots/items/bot-item-activity-marks'
import { normalizeBotItemActivityMarks } from '../../../../../shared/bots/items/bot-item-activity-marks'

type Marks = Record<string, BotItemActivityMark>

let pendingWrites = 0

/** Persists the whole map; until every such write settles, hydration keeps this window's map. */
export function writeBotItemActivityMarks(marks: Marks): void {
  pendingWrites += 1
  // A synchronous throw must not leave hydration held for good.
  new Promise<unknown>((resolve) => resolve(window.api.ui.set({ botItemActivityMarks: marks })))
    .catch(console.error)
    .finally(() => {
      pendingWrites -= 1
    })
}

/**
 * The marks hydration adopts: this window's own while a write is in flight (main echoes each write in order,
 * so the last echo is ours), else the persisted map. A failed write stops holding; the next echo reconverges.
 */
export function hydrateBotItemActivityMarks(persisted: unknown, local: Marks): Marks {
  return pendingWrites > 0 ? local : normalizeBotItemActivityMarks(persisted)
}
