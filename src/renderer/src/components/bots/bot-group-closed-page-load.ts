import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import {
  botItemsClosedInTimeOrder,
  filterBotItems,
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
  list: Pick<BotItemsShownList, 'closedReader' | 'items' | 'loadMoreClosed'>
}

export type PagedOwner = OwnedItem & { live: () => boolean }

type PageSlot = BotClosedRows & {
  key: string
  scopeKey: string
  bot: Bot
  items: readonly BotItem[]
  reader: GroupClosedMemberRead['list']['closedReader']
  load: GroupClosedMemberRead['list']['loadMoreClosed']
  error?: unknown
}

function blockingScopes(
  reads: readonly GroupClosedMemberRead[],
  step: ClosedStep
): ReadonlySet<string> {
  for (const { scopeKey, list } of reads) {
    if (!step.includes(scopeKey)) {
      continue
    }
    const latest = list.closedReader.snapshot()
    // A refresh moved the cutoff since the last merge. Settle its rows before requesting more.
    if (latest && latest.nextClosedCursor !== step.pages.get(scopeKey)?.nextClosedCursor) {
      return new Set()
    }
  }
  return step.cutoffKeys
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
    // Next needs every member's rows, but only the newest outstanding cursors can hold it up.
    const cutoff = args.step && blockingScopes(shownReads, args.step)
    // Removing a slot is permanent for this request, even if the same bot rejoins.
    const slots = new Set<PageSlot>(
      shownReads
        .filter((read) => !args.step || args.step.includes(read.scopeKey))
        .map((read) => {
          const { scopeKey, bot, list } = read
          const previous = args.step?.pages.get(scopeKey)
          // A formerly complete member may now have a tail behind a retreated cursor.
          const load =
            list.loadMoreClosed ??
            (previous?.nextClosedCursor
              ? list.closedReader.view({ key: scopeKey, read: previous }).loadMore
              : null)
          return {
            scopeKey,
            key: botRefKey(bot),
            bot,
            ...memberClosed(read),
            items: list.items,
            reader: list.closedReader,
            load: cutoff && !cutoff.has(scopeKey) ? null : load
          }
        })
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
        } else if (scopes.get(slot.key) !== slot.scopeKey || !slot.reader.live()) {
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
        const failed = [...slots].find((page) => 'error' in page)
        if (failed) {
          fail(failed.error)
          return
        }
        // Member reports can lag the raw read, including removals while a peer was loading.
        const pages = [...slots].map((slot) => {
          const { live: active, snapshot } = slot.reader
          const revision = snapshot()
          const live = () => active() && snapshot() === revision
          if (!revision) {
            return { ...slot, live }
          }
          args.step?.refresh(slot.scopeKey, revision)
          return {
            ...slot,
            items: revision.items,
            closed: filterBotItems(revision.items, slot.reader.filter),
            more: Boolean(revision.nextClosedCursor),
            end: botItemCursorPlace(revision.nextClosedCursor),
            live
          }
        })
        // A hidden member may have taken ownership since the page started.
        const owners = newestGroupItems(pages, (page) => page.items)
        for (const [uid, owner] of owners) {
          const listed = visible.owners.get(uid)
          if (listed && listed.item.version > owner.item.version) {
            owners.set(uid, listed)
          }
        }
        const items = botItemsClosedInTimeOrder(
          pages.map((page) => {
            const closed: BotItem[] = []
            for (const uid of new Set(page.closed.map((item) => item.uid))) {
              const owner = owners.get(uid)
              if (
                !owner ||
                botRefKey(owner.bot) !== page.key ||
                (owner.item.status !== 'done' && owner.item.status !== 'canceled')
              ) {
                continue
              }
              closed.push(owner.item)
              const listed = visible.owners.get(uid)
              const kept = pagedOwners.get(uid)
              if (
                (!listed || listed.item.version < owner.item.version) &&
                (!kept || !kept.live() || kept.item.version <= owner.item.version)
              ) {
                pagedOwners.set(uid, { ...owner, live: page.live })
              }
            }
            args.step?.include(page.scopeKey, closed)
            return { ...page, closed }
          })
        )
        const more = pages.some((page) => page.more)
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
