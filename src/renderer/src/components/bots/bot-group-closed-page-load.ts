import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import { botItemsClosedInTimeOrder } from '../../../../shared/bots/bot-item-groups'
import { botItemCursorPlace } from '../../../../shared/bots/bot-item-merge'
import type { BotItem } from '../../../../shared/bots/bot-items'
import {
  acquireActiveScopedBotItemsRead,
  scopedBotItemsReadKey
} from './items/bot-items-kept-cache'
import type { BotItemsClosedPage, BotItemsShownList } from './items/use-bot-items-shown-list'

export type GroupClosedMemberRead = {
  bot: Bot
  scopeKey: string
  list: Pick<BotItemsShownList, 'loadMoreClosed'>
}

type PageSlot = {
  key: string
  scopeKey: string
  bot: Bot
  closed: BotItem[]
  more: boolean
  endAt: number | null
  load: GroupClosedMemberRead['list']['loadMoreClosed']
  fetched?: readonly BotItem[]
  error?: unknown
}

export function runGroupClosedPageLoad<T extends GroupClosedMemberRead>(args: {
  shownReads: readonly T[]
  memberClosed: (read: T) => { closed: BotItem[]; more: boolean; endAt: number | null }
  current: () => ReadonlyMap<string, string> | null
  activeLoads: Set<() => void>
  pagedOwners: Map<string, Bot>
}): Promise<BotItemsClosedPage> {
  const { shownReads, memberClosed, current, activeLoads, pagedOwners } = args
  return new Promise<BotItemsClosedPage>((resolve, reject) => {
    // Removing a slot is permanent for this request, even if the same bot rejoins.
    const slots = new Set<PageSlot>(
      shownReads.map((read) => ({
        key: botRefKey(read.bot),
        scopeKey: read.scopeKey,
        bot: read.bot,
        ...memberClosed(read),
        load: read.list.loadMoreClosed
      }))
    )
    const changed = new Set<PageSlot>()
    let refreshTimeout: ReturnType<typeof setTimeout> | undefined
    const fail = (reason: unknown): void => {
      if (activeLoads.delete(reconcile)) {
        clearTimeout(refreshTimeout)
        reject(reason)
      }
    }
    const reconcile = (): void => {
      if (!activeLoads.has(reconcile)) {
        return
      }
      const scopes = current()
      if (!scopes) {
        fail(new Error('group_closed_page_cancelled'))
        return
      }
      let waiting = false
      let failed: PageSlot | undefined
      for (const slot of slots) {
        if (!scopes.has(slot.key)) {
          slots.delete(slot)
        } else if (scopes.get(slot.key) !== slot.scopeKey) {
          slots.delete(slot)
          changed.add(slot)
        } else if ('error' in slot) {
          failed ??= slot
        } else if (slot.load) {
          waiting = true
        }
      }
      for (const slot of changed) {
        if (!scopes.has(slot.key)) {
          changed.delete(slot)
        }
      }
      if (waiting) {
        return
      }
      if (failed) {
        fail(failed.error)
        return
      }
      try {
        const pages = [...slots]
        // A peer may have spent the last cursor. Wait for the new thread scope in this step.
        for (const slot of changed) {
          const scopeKey = scopes.get(slot.key)!
          if (
            scopeKey === scopedBotItemsReadKey(slot.bot, [], 'default') ||
            scopeKey === scopedBotItemsReadKey(slot.bot, null, 'default')
          ) {
            continue
          }
          const lease = acquireActiveScopedBotItemsRead(slot.key, scopeKey, null)
          const read = lease.initial
          lease.release(null)
          if (!read) {
            // A failed first read never populates the cache.
            refreshTimeout ??= setTimeout(
              () => fail(new Error('group_closed_page_cancelled')),
              30_000
            )
            return
          }
          const closed = read.items.filter(
            (item) => item.status === 'done' || item.status === 'canceled'
          )
          pages.push({
            ...slot,
            closed,
            fetched: closed,
            more: Boolean(read.nextClosedCursor),
            endAt: botItemCursorPlace(read.nextClosedCursor)?.at ?? null
          })
        }
        const items = botItemsClosedInTimeOrder(pages)
        const more = pages.some((page) => page.more)
        const owners = new Map<string, Bot>()
        for (const page of pages) {
          page.fetched?.forEach((item) => owners.set(item.uid, page.bot))
        }
        owners.forEach((bot, uid) => pagedOwners.set(uid, bot))
        clearTimeout(refreshTimeout)
        activeLoads.delete(reconcile)
        resolve({ items, more })
      } catch (error) {
        fail(error)
      }
    }
    activeLoads.add(reconcile)
    reconcile()
    for (const slot of slots) {
      const load = slot.load
      if (!load) {
        continue
      }
      queueMicrotask(async () => {
        if (!activeLoads.has(reconcile) || !slots.has(slot)) {
          return
        }
        if (current()?.get(slot.key) !== slot.scopeKey) {
          reconcile()
          return
        }
        try {
          const page = await load()
          if (!activeLoads.has(reconcile) || !slots.has(slot)) {
            return
          }
          slot.closed = [...slot.closed, ...page.items]
          slot.fetched = page.items
          slot.more = page.more
          slot.endAt = null
        } catch (error) {
          if (!activeLoads.has(reconcile) || !slots.has(slot)) {
            return
          }
          // A departing member can reject during cleanup. Recheck membership before failing its peers.
          slot.error = error
          queueMicrotask(reconcile)
          return
        }
        slot.load = null
        reconcile()
      })
    }
  })
}
