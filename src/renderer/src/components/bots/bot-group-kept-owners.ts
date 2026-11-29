// After a remount a group's open walk remembers whose each of its items is. A member's read holding one
// notes where it sat in Closed order; a later read of that member deep enough to reach that place
// without it shows it was removed. A read that stops above the place (a failed page below, or pages
// not read again yet) shows nothing about it.
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { BotItem } from '../../../../shared/bots/bot-items'
import type { BotItemsListRead } from '../../../../shared/bots/bot-item-schema'
import { botItemCursorPlace, botItemReaches } from '../../../../shared/bots/bot-item-merge'

/** A member's item read as the group reads it. */
export type KeptOwnerRead = { bot: BotRef; list: { read: BotItemsListRead | null } }

/** The member keyed `key` has a landed read that would hold `item` if it were still there. */
export function botReadCovers(
  read: KeptOwnerRead,
  key: string | undefined,
  item: BotItem
): boolean {
  const list = read.list.read
  if (key === undefined || list === null || botRefKey(read.bot) !== key) {
    return false
  }
  if (!list.nextClosedCursor) {
    return true
  }
  const place = botItemCursorPlace(list.nextClosedCursor)
  return place !== null && botItemReaches(item, place)
}

/** The kept items not noted yet that a read now holds, as it holds them. */
export function botKeptItemsHeld(
  kept: ReadonlyMap<string, string>,
  noted: ReadonlyMap<string, BotItem>,
  reads: readonly KeptOwnerRead[]
): Map<string, BotItem> {
  const held = new Map<string, BotItem>()
  if (kept.size === noted.size) {
    return held
  }
  for (const read of reads) {
    for (const item of read.list.read?.items ?? []) {
      if (kept.has(item.uid) && !noted.has(item.uid)) {
        held.set(item.uid, item)
      }
    }
  }
  return held
}
