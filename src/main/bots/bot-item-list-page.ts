// The CLI lists items in store order (last activity, then number), including when links decide
// which ones match. Counts describe the whole scoped list regardless of the selected filters.
import {
  BOT_ITEM_DAY_MS,
  BOT_ITEM_LIMITS,
  isBotItemStale,
  type BotItem
} from '../../shared/bots/bot-items'
import type { BotItemListQuery } from './bot-items-list-read'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemRecord } from './bot-items-schema'

export async function readBotItemListPage(
  host: {
    store(): Pick<BotItemsRemote, 'list'>
    views(rows: readonly BotItemRecord[]): Promise<BotItem[]>
  },
  query: BotItemListQuery,
  staleDays: number | null | undefined
) {
  const store = host.store()
  const { limit } = query
  if (staleDays === undefined) {
    const page = await store.list({ ...query, limit: limit + 1 })
    const rows = page.items.slice(0, limit)
    const last = rows.at(-1)
    return {
      items: await host.views(rows),
      counts: page.counts,
      nextCursor:
        page.items.length > limit && last ? `${last.lastActivityAt}:${last.number}` : undefined
    }
  }
  if (staleDays === null) {
    const { counts } = await store.list({ ...query, limit: 0 })
    return { items: [], counts }
  }

  const now = Date.now()
  const cutoff = now - staleDays * BOT_ITEM_DAY_MS
  // Seek past fresh rows; keep the ordinary cursor order even if an expired snooze moved the
  // item's effective stale clock. Only the shared predicate on the hydrated view decides staleness.
  let cursor =
    query.cursor && query.cursor.at <= cutoff
      ? query.cursor
      : { at: cutoff, number: Number.MAX_SAFE_INTEGER }
  const size = BOT_ITEM_LIMITS.listPageMax
  let page = await store.list({ ...query, limit: size, cursor })
  const { counts } = page
  const items: BotItem[] = []
  let nextCursor: string | undefined
  for (;;) {
    // Links can veto a candidate, never make a fresh, snoozed or closed item stale.
    const candidates = page.items.filter((row) =>
      isBotItemStale({ ...row, links: [] }, staleDays, now)
    )
    const views = await host.views(candidates)
    for (const [index, item] of views.entries()) {
      if (!isBotItemStale(item, staleDays, now)) {
        continue
      }
      if (items.length === limit) {
        return { items, counts, nextCursor }
      }
      items.push(item)
      const row = candidates[index]!
      nextCursor = `${row.lastActivityAt}:${row.number}`
    }
    const last = page.items.at(-1)
    if (!last || page.items.length < size) {
      return { items, counts }
    }
    cursor = { at: last.lastActivityAt, number: last.number }
    page = await store.list({ ...query, limit: size, cursor, skipCounts: true })
  }
}
