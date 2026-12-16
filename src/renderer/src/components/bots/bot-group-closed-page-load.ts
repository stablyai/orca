import { useMemo, useState, type RefObject } from 'react'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import { botItemsClosedInTimeOrder } from '../../../../shared/bots/bot-item-groups'
import { botItemCursorPlace, botItemReaches } from '../../../../shared/bots/bot-item-merge'
import type { BotItem } from '../../../../shared/bots/bot-items'
import type { BotItemsClosedPage, BotItemsShownList } from './items/use-bot-items-shown-list'
import type { BotHostReadState } from './use-bot-host-read'

export type GroupClosedMemberRead = {
  bot: Bot
  scopeKey: string
  list: Pick<BotItemsShownList, 'loadMoreClosed' | 'read'>
  itemsFresh: boolean
  state: BotHostReadState
  retry: () => void
}

export type GroupClosedReports<T> = ReadonlyMap<
  string,
  { scopeKey: string; read: T | undefined; lastFresh: T | undefined }
>

export function groupClosedReports<T extends GroupClosedMemberRead>(
  scopes: ReadonlyMap<string, string>,
  shownReads: readonly T[],
  botIds: readonly string[] | null,
  previous?: GroupClosedReports<T>
): GroupClosedReports<T> {
  const members = [...scopes]
  const selected = botIds && members.filter(([key]) => botIds.some((id) => key.endsWith(`\0${id}`)))
  const reads = new Map(shownReads.map((read) => [botRefKey(read.bot), read]))
  return new Map(
    (selected?.length ? selected : members).map(([key, scopeKey]) => {
      const report = reads.get(key)
      const read = report?.scopeKey === scopeKey ? report : undefined
      const lastFresh = read?.itemsFresh ? read : previous?.get(key)?.lastFresh
      return [key, { scopeKey, read, lastFresh }]
    })
  )
}

type ClosedRows = { closed: BotItem[]; more: boolean; endAt: number | null }

type PageSlot = ClosedRows & {
  key: string
  scopeKey: string
  bot: Bot
  boundary: ReturnType<typeof botItemCursorPlace>
  load: GroupClosedMemberRead['list']['loadMoreClosed']
  fetched?: readonly BotItem[]
  error?: unknown
}

type PageProgress = {
  slots: Set<PageSlot>
  changed: Map<string, PageSlot | undefined>
  groupEnd: number
}

export function useGroupClosedPageLoad<T extends GroupClosedMemberRead>(
  shownReads: readonly T[],
  memberClosed: (read: T) => ClosedRows,
  generation: object,
  visible: RefObject<{ generation: object; reports: GroupClosedReports<T> } | null>,
  activeLoadsRef: RefObject<Set<() => void>>,
  pagedOwners: RefObject<Map<string, Bot>>
): GroupClosedMemberRead['list']['loadMoreClosed'] {
  const [retry, setRetry] = useState<{
    generation: typeof generation
    load: () => Promise<BotItemsClosedPage>
  } | null>(null)
  return useMemo(() => {
    if (retry?.generation === generation) {
      return () => {
        setRetry(null)
        return retry.load()
      }
    }
    if (!shownReads.some((read) => read.list.loadMoreClosed)) {
      return null
    }
    return (): Promise<BotItemsClosedPage> =>
      runGroupClosedPageLoad({
        memberClosed,
        current: () =>
          visible.current?.generation === generation ? visible.current.reports : null,
        keepRetry: (load) => setRetry({ generation, load }),
        activeLoads: activeLoadsRef.current,
        pagedOwners: pagedOwners.current
      })
  }, [shownReads, memberClosed, generation, retry, visible, activeLoadsRef, pagedOwners])
}

export function runGroupClosedPageLoad<T extends GroupClosedMemberRead>(
  args: {
    memberClosed: (read: T) => ClosedRows
    current: () => GroupClosedReports<T> | null
    keepRetry: (retry: () => Promise<BotItemsClosedPage>) => void
    activeLoads: Set<() => void>
    pagedOwners: Map<string, Bot>
  },
  progress?: PageProgress
): Promise<BotItemsClosedPage> {
  const { memberClosed, current, activeLoads, pagedOwners } = args
  return new Promise<BotItemsClosedPage>((resolve, reject) => {
    // Removing a slot is permanent for this request, even if the same bot rejoins.
    const slots = progress?.slots ?? new Set<PageSlot>()
    const changed = progress?.changed ?? new Map<string, PageSlot | undefined>()
    const retried = new Set<string>()
    for (const [key, { read, lastFresh }] of current() ?? []) {
      if (progress) {
        if (changed.has(key) && read?.state === 'failed' && !read.itemsFresh) {
          // A retry can republish the kept list with the same failure before its read lands.
          retried.add(read.scopeKey)
          read.retry()
        }
        continue
      }
      const slot = lastFresh && {
        key,
        scopeKey: lastFresh.scopeKey,
        bot: lastFresh.bot,
        ...memberClosed(lastFresh),
        boundary: botItemCursorPlace(lastFresh.list.read?.nextClosedCursor),
        load: lastFresh.list.loadMoreClosed
      }
      if (slot && read?.itemsFresh) {
        slots.add(slot)
      } else {
        changed.set(key, slot)
      }
    }
    const boundaries = [...slots].flatMap(({ boundary }) => (boundary ? [boundary.at] : []))
    const groupEnd = progress?.groupEnd ?? (boundaries.length ? Math.max(...boundaries) : Infinity)
    let refreshTimeout: ReturnType<typeof setTimeout> | undefined
    const fail = (reason: unknown): void => {
      if (activeLoads.delete(reconcile)) {
        clearTimeout(refreshTimeout)
        reject(reason)
      }
    }
    const failRefresh = (): void => {
      args.keepRetry(() => runGroupClosedPageLoad(args, { slots, changed, groupEnd }))
      fail(new Error('group_closed_page_refresh_failed'))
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
        } else if (scopes.get(slot.key)?.scopeKey !== slot.scopeKey) {
          slots.delete(slot)
          changed.set(slot.key, slot)
        } else if ('error' in slot) {
          failed ??= slot
        } else if (slot.load) {
          waiting = true
        }
      }
      for (const key of changed.keys()) {
        if (!scopes.has(key)) {
          changed.delete(key)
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
        const pages: (ClosedRows & Pick<PageSlot, 'bot' | 'fetched'>)[] = [...slots]
        // A peer may have spent the last cursor. Wait for the new thread scope in this step.
        for (const [key, slot] of changed) {
          const read = scopes.get(key)?.read
          if (!read?.itemsFresh) {
            if (read?.state === 'failed' && !retried.has(read.scopeKey)) {
              failRefresh()
              return
            }
            if (read && read.state !== 'failed') {
              retried.delete(read.scopeKey)
            }
            waiting = true
            continue
          }
          const fresh = memberClosed(read)
          const captured = new Set(slot?.closed.map((item) => item.uid))
          // A newly closed row above the original cursor must not spend a place in the fixed walk.
          const closed = fresh.closed.filter((item) => {
            if (!slot) {
              return item.lastActivityAt <= groupEnd
            }
            return (
              captured.has(item.uid) ||
              (slot.more && slot.boundary && !botItemReaches(item, slot.boundary))
            )
          })
          pages.push({ ...fresh, bot: read.bot, closed, fetched: closed })
        }
        if (waiting) {
          refreshTimeout ??= setTimeout(failRefresh, 30_000)
          return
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
        if (current()?.get(slot.key)?.scopeKey !== slot.scopeKey) {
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
