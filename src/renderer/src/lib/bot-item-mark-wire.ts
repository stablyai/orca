// What this window sends the bot's host for a local edit of an item's mark, which is not always the stored mark.
import type { BotItemActivityMark } from '../../../shared/bots/bot-item-activity-marks'

/** Per mark key, the furthest read this window's own edits made that no host answer has shown yet. */
const ownReads = new Map<string, number>()

/**
 * The mark to send for a local edit from `previous` to `mark`. A write without an unread drops every stored
 * unread its read reaches, and the stored read may be one adopted from another device, from before it re-marked
 * the item unread. So a Clear (the clear moved) sends no read past what it clears, unless this window read
 * further itself and the host hasn't shown that read yet (an earlier Read still queued, or one that failed).
 * The store keeps its read; the host keeps the higher read either way.
 */
export function wireBotItemMark(
  key: string,
  mark: BotItemActivityMark | null,
  previous: BotItemActivityMark | undefined
): BotItemActivityMark | null {
  if (!mark) {
    ownReads.delete(key)
    return null
  }
  const seen = mark.seen ?? 0
  if (seen > (previous?.seen ?? 0)) {
    ownReads.set(key, Math.max(ownReads.get(key) ?? 0, seen))
  }
  const cleared = mark.cleared ?? 0
  if (cleared <= (previous?.cleared ?? 0) || seen <= cleared) {
    return mark
  }
  const sent = Math.max(cleared, Math.min(seen, ownReads.get(key) ?? 0))
  return sent === seen ? mark : { ...mark, seen: sent }
}

/** A host answer for the key: a read of this window's it shows is no longer this window's alone. */
export function noteAnsweredBotItemMark(key: string, host: BotItemActivityMark | undefined): void {
  if ((host?.seen ?? 0) >= (ownReads.get(key) ?? Infinity)) {
    ownReads.delete(key)
  }
}

export function clearOwnBotItemReads(): void {
  ownReads.clear()
}
