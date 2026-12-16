import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { BotItemsWhose } from '../../../../../shared/bots/bot-chat-people'
import { BOT_ITEM_LIMITS, type BotItem } from '../../../../../shared/bots/bot-items'
import type { BotItemsListRead } from '../../../../../shared/bots/bot-item-schema'
import { createBotHostKeptValues } from '../bot-host-read-entry'

/** Bots whose last Items list stays after their tabs close. */
export const KEPT_ITEM_LISTS = 8
export const KEPT_COMPACT_ITEM_LISTS = 64
// The list can outlive the per-bot marks when opens and cache releases land in different orders.
export type BotItemsOpenedMark = { eventId?: string }
export const openedMarkByRead = new WeakMap<BotItemsListRead, BotItemsOpenedMark>()
export const EMPTY_SCOPED_BOT_ITEMS_READ: BotItemsListRead = {
  items: [],
  counts: {},
  seenEventId: 'e0'
}

export function scopedBotItemsReadKey(
  bot: BotRef,
  chats: readonly string[] | null,
  whose: BotItemsWhose
): string {
  return JSON.stringify([botRefKey(bot), chats, whose])
}

export function compactBotItemsForKeep(read: BotItemsListRead): BotItemsListRead {
  const open: BotItem[] = []
  const closed: BotItem[] = []
  for (const item of read.items) {
    if (item.status === 'done' || item.status === 'canceled') {
      closed.push(item)
    } else {
      open.push(item)
    }
  }
  if (closed.length <= BOT_ITEM_LIMITS.listPage) {
    return read
  }
  const keptClosed = closed.slice(0, BOT_ITEM_LIMITS.listPage)
  const end = keptClosed.at(-1)!
  const { nextClosedCursor: _old, ...rest } = read
  const compact = {
    ...rest,
    items: [...open, ...keptClosed],
    nextClosedCursor: `${end.lastActivityAt}:${end.number}`
  }
  const mark = openedMarkByRead.get(read)
  if (mark) {
    openedMarkByRead.set(compact, mark)
  }
  return compact
}

const activeScopedReads = new Map<string, { count: number; value: BotItemsListRead | null }>()
const keptScopedReads = createBotHostKeptValues<BotItemsListRead>(
  KEPT_ITEM_LISTS,
  compactBotItemsForKeep,
  KEPT_COMPACT_ITEM_LISTS
)

export function acquireActiveScopedBotItemsRead(
  key: string,
  fallback: BotItemsListRead | null
): {
  initial: BotItemsListRead | null
  update: (value: BotItemsListRead) => void
  release: (finalFallback: BotItemsListRead | null) => void
} {
  const existing = activeScopedReads.get(key)
  const keptSeed = keptScopedReads.take(key)
  const initial = fallback ?? existing?.value ?? keptSeed
  const record = existing ?? { count: 0, value: initial }
  record.count += 1
  if (initial && !record.value) {
    record.value = initial
  }
  activeScopedReads.set(key, record)
  return {
    initial,
    update: (value) => {
      record.value = value
    },
    release: (finalFallback) => {
      record.count -= 1
      if (record.count <= 0 && activeScopedReads.get(key) === record) {
        activeScopedReads.delete(key)
        keptScopedReads.keepClosed(key, record.value ?? finalFallback)
      }
    }
  }
}
