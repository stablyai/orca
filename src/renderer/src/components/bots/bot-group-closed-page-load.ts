import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import { botItemsClosedInTimeOrder } from '../../../../shared/bots/bot-item-groups'
import type { BotItem } from '../../../../shared/bots/bot-items'
import type { BotItemsClosedPage, BotItemsShownList } from './items/use-bot-items-shown-list'

export type GroupClosedMemberRead = {
  bot: Bot
  list: Pick<BotItemsShownList, 'closedEndAt' | 'closedEnded' | 'items' | 'loadMoreClosed'>
}

type PageSlot = {
  key: string
  bot: Bot
  closed: BotItem[]
  more: boolean
  endAt: number | null
  load: GroupClosedMemberRead['list']['loadMoreClosed']
  fetched?: readonly BotItem[]
  error?: unknown
}

export class GroupClosedPageFailed extends Error {
  readonly loaded: ReadonlySet<string>

  constructor(cause: unknown, pages: readonly PageSlot[]) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    this.loaded = new Set(pages.flatMap((page) => page.closed.map((item) => item.uid)))
  }
}

export function runGroupClosedPageLoad<T extends GroupClosedMemberRead>(args: {
  shownReads: readonly T[]
  memberClosed: (read: T) => { closed: BotItem[]; more: boolean; endAt: number | null }
  memberKeysRef: { current: ReadonlySet<string> }
  mountedRef: { current: boolean }
  activeLoads: Set<() => void>
  pagedOwners: Map<string, Bot>
}): Promise<BotItemsClosedPage> {
  const { shownReads, memberClosed, memberKeysRef, mountedRef, activeLoads, pagedOwners } = args
  return new Promise<BotItemsClosedPage>((resolve, reject) => {
    // Removing a slot is permanent for this request, even if the same bot rejoins.
    const slots = new Set<PageSlot>(
      shownReads.map((read) => ({
        key: botRefKey(read.bot),
        bot: read.bot,
        ...memberClosed(read),
        load: read.list.loadMoreClosed
      }))
    )
    const fail = (reason: unknown): void => {
      if (activeLoads.delete(reconcile)) {
        reject(reason)
      }
    }
    const reconcile = (): void => {
      if (!mountedRef.current) {
        fail(new Error('group_closed_page_cancelled'))
        return
      }
      let waiting = false
      for (const slot of slots) {
        if (!memberKeysRef.current.has(slot.key)) {
          slots.delete(slot)
        } else if (slot.load) {
          waiting = true
        }
      }
      if (waiting) {
        return
      }
      try {
        const pages = [...slots]
        const failed = pages.find((page) => 'error' in page)
        if (failed) {
          fail(new GroupClosedPageFailed(failed.error, pages))
          return
        }
        const items = botItemsClosedInTimeOrder(pages)
        const more = pages.some((page) => page.more)
        const owners = new Map<string, Bot>()
        for (const page of pages) {
          page.fetched?.forEach((item) => owners.set(item.uid, page.bot))
        }
        owners.forEach((bot, uid) => pagedOwners.set(uid, bot))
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
        if (!mountedRef.current || !memberKeysRef.current.has(slot.key)) {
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
          // The failing member may leave before the remaining pages finish.
          slot.error = error
        }
        slot.load = null
        reconcile()
      })
    }
  })
}
