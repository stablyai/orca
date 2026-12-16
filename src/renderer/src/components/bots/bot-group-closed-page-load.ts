import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import { botItemsClosedInTimeOrder } from '../../../../shared/bots/bot-item-groups'
import { botItemCursorPlace, mergeBotItemsByUid } from '../../../../shared/bots/bot-item-merge'
import type { BotItem } from '../../../../shared/bots/bot-items'
import { ClosedPageCancelled, type ClosedStep } from './items/bot-items-closed-pages'
import type { BotItemsClosedPage, BotItemsShownList } from './items/use-bot-items-shown-list'

export type GroupClosedMemberRead = {
  bot: Bot
  scopeKey: string
  list: Pick<BotItemsShownList, 'closedEndAt' | 'closedEnded' | 'items' | 'loadMoreClosed'>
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
  memberKeysRef: { current: ReadonlySet<string> }
  mountedRef: { current: boolean }
  activeLoads: Set<() => void>
  pagedOwners: Map<string, Bot>
  step?: ClosedStep
}): Promise<BotItemsClosedPage> {
  const { shownReads, memberClosed, memberKeysRef, mountedRef, activeLoads, pagedOwners } = args
  return new Promise<BotItemsClosedPage>((resolve, reject) => {
    // Removing a slot is permanent for this request, even if the same bot rejoins.
    const slots = new Set<PageSlot>(
      shownReads
        .filter((read) => !args.step || args.step.includes(read.scopeKey))
        .map((read) => ({
          scopeKey: read.scopeKey,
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
        fail(new ClosedPageCancelled())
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
          fail(failed.error)
          return
        }
        const ordered = botItemsClosedInTimeOrder(pages)
        const eligible = args.step?.eligible
        const items = eligible ? ordered.filter((item) => eligible.has(item.uid)) : ordered
        const more = pages.some((page) => page.more)
        for (const page of pages) {
          page.fetched?.forEach((item) => pagedOwners.set(item.uid, page.bot))
        }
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
          const page = await load(args.step)
          if (!activeLoads.has(reconcile) || !slots.has(slot)) {
            return
          }
          slot.closed = mergeBotItemsByUid(slot.closed, page.items)
          slot.fetched = page.items
          slot.more = page.more
          const cursor = args.step?.pages.get(slot.scopeKey)?.nextClosedCursor
          slot.endAt = botItemCursorPlace(cursor)?.at ?? null
        } catch (error) {
          if (!activeLoads.has(reconcile) || !slots.has(slot)) {
            return
          }
          if (error instanceof ClosedPageCancelled) {
            fail(error)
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
