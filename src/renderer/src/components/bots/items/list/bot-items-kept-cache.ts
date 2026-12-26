import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { BotItemsWhose } from '../../../../../../shared/bots/chats/bot-chat-people'
import { BOT_ITEM_LIMITS, type BotItem } from '../../../../../../shared/bots/items/bot-items'
import type { BotItemsListRead } from '../../../../../../shared/bots/items/bot-item-schema'
import { BoundedMap } from '../../../../../../shared/collections/bounded-map'
import { createBotHostKeptValues } from '../../hosts/bot-host-read-entry'

/** Bots whose last Items list stays after their tabs close. */
export const KEPT_ITEM_LISTS = 8
export const KEPT_COMPACT_ITEM_LISTS = 64
// The list can outlive the per-bot marks when opens and cache releases land in different orders.
type BotItemsOpenedMark = { eventId?: string }
export const openedMarks = new BoundedMap<string, BotItemsOpenedMark>({
  maxEntries: KEPT_COMPACT_ITEM_LISTS
})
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

type ScopedRead = {
  botKey: string
  mark: BotItemsOpenedMark
  count: number
  value: BotItemsListRead | null
}
const activeScopedReads = new Map<string, ScopedRead>()
const keptScopedReads = createBotHostKeptValues<ScopedRead>(
  KEPT_ITEM_LISTS,
  (scope) => ({ ...scope, value: scope.value && compactBotItemsForKeep(scope.value) }),
  KEPT_COMPACT_ITEM_LISTS
)

// A group can cache a list before the bot's own tab moves its mark, and outlive the bounded map.
export function sharedBotItemsOpenedMark(
  botKey: string,
  read: BotItemsListRead | null
): BotItemsOpenedMark {
  const opened = openedMarks.peek(botKey)
  if (opened) {
    return opened
  }
  for (const scopes of [activeScopedReads, keptScopedReads]) {
    for (const scope of scopes.values()) {
      if (scope.botKey === botKey) {
        return scope.mark
      }
    }
  }
  return (read && openedMarkByRead.get(read)) ?? {}
}

export function acquireActiveScopedBotItemsRead(
  botKey: string,
  key: string,
  fallback: BotItemsListRead | null
): {
  initial: BotItemsListRead | null
  update: (value: BotItemsListRead) => void
  release: (finalFallback: BotItemsListRead | null) => void
} {
  const existing = activeScopedReads.get(key)
  const keptSeed = keptScopedReads.take(key)
  const initial = fallback ?? existing?.value ?? keptSeed?.value ?? null
  const record = existing ?? {
    botKey,
    mark: keptSeed?.mark ?? sharedBotItemsOpenedMark(botKey, initial),
    count: 0,
    value: initial
  }
  record.count += 1
  if (initial) {
    record.value ??= initial
    openedMarkByRead.set(initial, record.mark)
  }
  activeScopedReads.set(key, record)
  return {
    initial,
    update: (value) => {
      openedMarkByRead.set(value, record.mark)
      record.value = value
    },
    release: (finalFallback) => {
      record.count -= 1
      if (record.count <= 0 && activeScopedReads.get(key) === record) {
        activeScopedReads.delete(key)
        record.value ??= finalFallback
        if (record.value) {
          keptScopedReads.keepClosed(key, record)
        }
      }
    }
  }
}
