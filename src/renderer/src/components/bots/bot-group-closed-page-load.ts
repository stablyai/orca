import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import {
  botItemsClosedInTimeOrder,
  type BotClosedRows
} from '../../../../shared/bots/bot-item-groups'
import { botItemCursorPlace } from '../../../../shared/bots/bot-item-merge'
import type { BotItem } from '../../../../shared/bots/bot-items'
import { ClosedPageCancelled, type ClosedStep } from './items/bot-items-closed-pages'
import type { BotItemsClosedPage, BotItemsShownList } from './items/use-bot-items-shown-list'
import { newestGroupItems, type OwnedItem } from './bot-group-item-merge'

export type GroupClosedMemberRead = {
  bot: Bot
  scopeKey: string
  list: Pick<BotItemsShownList, 'closedLive' | 'items' | 'loadMoreClosed'>
}

export type PagedOwner = OwnedItem & { live: () => boolean }

type PageSlot = BotClosedRows & {
  key: string
  scopeKey: string
  bot: Bot
  items: readonly BotItem[]
  live: () => boolean
  load: GroupClosedMemberRead['list']['loadMoreClosed']
  fetched?: readonly BotItem[]
  error?: unknown
}

export function runGroupClosedPageLoad<T extends GroupClosedMemberRead>(args: {
  shownReads: readonly T[]
  memberClosed: (read: T) => BotClosedRows
  current: () => {
    memberScopes: ReadonlyMap<string, string>
    owners: ReadonlyMap<string, OwnedItem>
  } | null
  activeLoads: Set<() => void>
  pagedOwners: Map<string, PagedOwner>
  step?: ClosedStep
}): Promise<BotItemsClosedPage> {
  const { shownReads, memberClosed, current, activeLoads, pagedOwners } = args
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
          items: read.list.items,
          live: read.list.closedLive,
          load: read.list.loadMoreClosed
        }))
    )
    const fail = (reason: unknown): void => {
      if (activeLoads.delete(reconcile)) {
        reject(reason)
      }
    }
    const reconcile = (): void => {
      const visible = current()
      if (!visible) {
        fail(new ClosedPageCancelled())
        return
      }
      const scopes = visible.memberScopes
      let waiting = false
      for (const slot of slots) {
        if (!scopes.has(slot.key)) {
          args.step?.remove(slot.scopeKey)
          slots.delete(slot)
        } else if (scopes.get(slot.key) !== slot.scopeKey || !slot.live()) {
          fail(new ClosedPageCancelled())
          return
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
        // Hidden members and refreshes can supersede a Closed row while its page is in flight.
        const owners = newestGroupItems(pages, (page) => page.items)
        for (const [uid, owner] of owners) {
          const listed = visible.owners.get(uid)
          if (listed && listed.item.version > owner.item.version) {
            owners.set(uid, listed)
          }
        }
        const items = botItemsClosedInTimeOrder(
          pages.map((page) => ({
            ...page,
            closed: [...new Set(page.closed.map((item) => item.uid))].flatMap((uid) => {
              const owner = owners.get(uid)
              return owner?.bot === page.bot &&
                (owner.item.status === 'done' || owner.item.status === 'canceled')
                ? [owner.item]
                : []
            })
          }))
        )
        const more = pages.some((page) => page.more)
        for (const page of pages) {
          for (const item of page.fetched ?? []) {
            const owner = owners.get(item.uid)
            const kept = pagedOwners.get(item.uid)
            if (
              owner?.bot === page.bot &&
              owner.item === item &&
              (!kept || !kept.live() || kept.item.version <= item.version)
            ) {
              pagedOwners.set(item.uid, { ...owner, live: page.live })
            }
          }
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
        try {
          const page = await load(args.step)
          if (!activeLoads.has(reconcile) || !slots.has(slot)) {
            return
          }
          slot.items = page.read?.items ?? [...slot.items, ...page.items]
          slot.closed = [...slot.closed, ...page.items]
          slot.fetched = page.items
          slot.more = page.more
          slot.end = botItemCursorPlace(page.read?.nextClosedCursor)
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
