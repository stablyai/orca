import type { BotItem } from '../../../../../shared/bots/items/bot-items'

// Reassignment can leave two versions of the same uid in flight, each with its own mark.
export function createGroupSeenLookup(
  shownReads: readonly { list: { shown: readonly BotItem[] }; seenEventId: string | null }[]
): (item: BotItem) => string {
  let marks: Map<BotItem, string> | undefined
  return (item: BotItem) => {
    if (!marks) {
      marks = new Map()
      for (const read of shownReads) {
        for (const shown of read.list.shown) {
          marks.set(shown, read.seenEventId ?? '')
        }
      }
    }
    return marks.get(item) ?? ''
  }
}
