import { useMemo, useState, type RefObject } from 'react'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { botItemsClosedInTimeOrder } from '../../../../../shared/bots/bot-item-groups'
import { botItemCursorPlace, botItemReaches } from '../../../../../shared/bots/items/bot-item-merge'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import type { BotItemsClosedPage, BotItemsShownList } from '../items/list/use-bot-items-shown-list'

export type GroupClosedMemberRead = {
  bot: Bot
  scopeKey: string
  list: Pick<BotItemsShownList, 'loadMoreClosed' | 'read'>
  itemsFresh: boolean
  retryItems: (() => void) | null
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

type MemberBounds = {
  uids: ReadonlySet<string>
  boundary: ReturnType<typeof botItemCursorPlace>
}

export type GroupClosedWalk = {
  members: ReadonlyMap<string, MemberBounds | undefined>
  groupEnd: number
  status?: 'done' | 'canceled'
}

export type GroupClosedPaging = {
  loadMoreClosed: BotItemsShownList['loadMoreClosed']
  closedWalk: {
    capture: (status?: GroupClosedWalk['status']) => GroupClosedWalk
    load: (walk: GroupClosedWalk, known: readonly string[]) => Promise<BotItemsClosedPage>
  }
}

// Keep only the opening IDs and cursors in walk memory, never the readers or item bodies.
function captureWalk<T extends GroupClosedMemberRead>(
  reports: GroupClosedReports<T> | null,
  memberClosed: (read: T) => ClosedRows
): GroupClosedWalk {
  const members = new Map<string, MemberBounds | undefined>()
  let groupEnd: number | null = null
  for (const [key, { read, lastFresh }] of reports ?? []) {
    const shown = read?.list.read ? read : lastFresh
    if (!shown) {
      members.set(key, undefined)
      continue
    }
    const boundary = botItemCursorPlace(shown.list.read?.nextClosedCursor)
    if (boundary) {
      groupEnd = Math.max(groupEnd ?? -Infinity, boundary.at)
    }
    const uids = new Set(memberClosed(shown).closed.map((item) => item.uid))
    members.set(key, { boundary, uids })
  }
  return { members, groupEnd: groupEnd ?? Infinity }
}

type PageSlot = ClosedRows & {
  scopeKey: string
  bot: Bot
  loading: boolean
  fetched: readonly BotItem[]
  error?: unknown
}

export function useGroupClosedPageLoad<T extends GroupClosedMemberRead>(
  shownReads: readonly T[],
  memberClosed: (read: T) => ClosedRows,
  generation: object,
  visible: RefObject<{ generation: object; reports: GroupClosedReports<T> } | null>,
  activeLoadsRef: RefObject<Set<() => void>>,
  pagedOwners: RefObject<Map<string, Bot>>
): GroupClosedPaging {
  const [retry, setRetry] = useState<{
    generation: object
    walk?: GroupClosedWalk
    load: () => Promise<BotItemsClosedPage>
  } | null>(null)
  return useMemo(() => {
    const current = () =>
      visible.current?.generation === generation ? visible.current.reports : null
    const saved = retry?.generation === generation ? retry : null
    const load = (walk?: GroupClosedWalk, known?: readonly string[]) => {
      if (retry) {
        setRetry(null)
        if (saved && saved.walk === walk) {
          return saved.load()
        }
      }
      return runGroupClosedPageLoad({
        memberClosed,
        current,
        walk,
        known,
        keepRetry: (load) => setRetry({ generation, walk, load }),
        activeLoads: activeLoadsRef.current,
        pagedOwners: pagedOwners.current
      })
    }
    const more = (saved && !saved.walk) || shownReads.some((read) => read.list.loadMoreClosed)
    return {
      loadMoreClosed: more ? () => load() : null,
      closedWalk: {
        capture: (status) => ({ ...captureWalk(current(), memberClosed), status }),
        load
      }
    }
  }, [shownReads, memberClosed, generation, retry, visible, activeLoadsRef, pagedOwners])
}

export function runGroupClosedPageLoad<T extends GroupClosedMemberRead>(
  args: {
    memberClosed: (read: T) => ClosedRows
    current: () => GroupClosedReports<T> | null
    walk?: GroupClosedWalk
    known?: readonly string[]
    keepRetry: (retry: () => Promise<BotItemsClosedPage>) => void
    activeLoads: Set<() => void>
    pagedOwners: Map<string, Bot>
  },
  progress?: Map<string, PageSlot | null>
): Promise<BotItemsClosedPage> {
  const { memberClosed, current, activeLoads, pagedOwners } = args
  return new Promise<BotItemsClosedPage>((resolve, reject) => {
    const reports = current()
    const bounds = args.walk ?? captureWalk(reports, memberClosed)
    const known = new Set(args.known)
    // A null slot awaits its reader. A removed slot stays out even if the same bot rejoins.
    const slots =
      progress ??
      new Map<string, PageSlot | null>(Array.from(bounds.members.keys(), (key) => [key, null]))
    const retried = new Set<string>()
    if (progress) {
      for (const [key, slot] of slots) {
        const read = reports?.get(key)?.read
        if (!slot && read?.retryItems && !read.itemsFresh) {
          // A retry can republish the kept list with the same failure before its read lands.
          retried.add(read.scopeKey)
          read.retryItems()
        }
      }
    }
    let refreshTimeout: ReturnType<typeof setTimeout> | undefined
    const fail = (reason: unknown): void => {
      if (activeLoads.delete(reconcile)) {
        clearTimeout(refreshTimeout)
        reject(reason)
      }
    }
    const failRefresh = (): void => {
      // A board step can reuse the loader across pages. Only its first read resumes these slots.
      let saved: typeof slots | undefined = slots
      args.keepRetry(() => {
        const resume = saved
        saved = undefined
        return runGroupClosedPageLoad({ ...args, walk: bounds }, resume)
      })
      fail(new Error('group_closed_page_refresh_failed'))
    }
    const start = (key: string, read: T): PageSlot => {
      const bound = bounds.members.get(key)
      const inWalk = (item: BotItem): boolean => {
        if (!bound) {
          return item.lastActivityAt <= bounds.groupEnd
        }
        // Only List can have opening rows still waiting behind another member's cursor.
        return bound.uids.has(item.uid)
          ? !bounds.status
          : Boolean(bound.boundary && !botItemReaches(item, bound.boundary))
      }
      const fresh = memberClosed(read)
      const closed = fresh.closed.filter(inWalk)
      const fetched = closed.filter((item) => !bound?.uids.has(item.uid) && !known.has(item.uid))
      const { scopeKey, bot } = read
      const slot: PageSlot = { ...fresh, closed, scopeKey, bot, loading: false, fetched }
      // A refresh that only repeated the kept page hasn't supplied the next row yet.
      const load = read.list.loadMoreClosed
      if (!load || fetched.some((item) => !bounds.status || item.status === bounds.status)) {
        return slot
      }
      slot.loading = true
      queueMicrotask(async () => {
        if (!activeLoads.has(reconcile) || slots.get(key) !== slot) {
          return
        }
        if (current()?.get(key)?.scopeKey !== slot.scopeKey) {
          reconcile()
          return
        }
        try {
          const page = await load()
          if (!activeLoads.has(reconcile) || slots.get(key) !== slot) {
            return
          }
          slot.fetched = page.items.filter(inWalk)
          slot.closed = [...slot.closed, ...slot.fetched]
          slot.more = page.more
          slot.endAt = null
        } catch (error) {
          if (!activeLoads.has(reconcile) || slots.get(key) !== slot) {
            return
          }
          // A departing member can reject during cleanup. Recheck membership before failing its peers.
          slot.error = error
          queueMicrotask(reconcile)
          return
        }
        slot.loading = false
        reconcile()
      })
      return slot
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
      try {
        let loading = false
        let refreshing = false
        let refreshFailed = false
        let failed: PageSlot | undefined
        const pages: PageSlot[] = []
        for (const [key, previous] of slots) {
          const report = scopes.get(key)
          if (!report) {
            slots.delete(key)
            continue
          }
          let slot = previous
          if (slot?.scopeKey !== report.scopeKey) {
            const { read } = report
            if (!read?.itemsFresh) {
              slots.set(key, null)
              if (read?.retryItems && !retried.has(read.scopeKey)) {
                refreshFailed = true
              } else if (read && !read.retryItems) {
                retried.delete(read.scopeKey)
              }
              refreshing = true
              continue
            }
            slot = start(key, read)
            slots.set(key, slot)
          }
          if ('error' in slot) {
            failed ??= slot
          } else if (slot.loading) {
            loading = true
          }
          pages.push(slot)
        }
        if (loading) {
          clearTimeout(refreshTimeout)
          refreshTimeout = undefined
          return
        }
        if (failed) {
          fail(failed.error)
          return
        }
        if (refreshFailed) {
          failRefresh()
          return
        }
        if (refreshing) {
          refreshTimeout ??= setTimeout(failRefresh, 30_000)
          return
        }
        // The board shows every loaded row, including those older than a peer's cursor.
        const items = botItemsClosedInTimeOrder(
          bounds.status ? pages.map(({ closed }) => ({ closed, more: false })) : pages
        )
        const more = pages.some((page) => page.more)
        for (const page of pages) {
          page.fetched.forEach((item) => pagedOwners.set(item.uid, page.bot))
        }
        clearTimeout(refreshTimeout)
        activeLoads.delete(reconcile)
        resolve({ items, more })
      } catch (error) {
        fail(error)
      }
    }
    activeLoads.add(reconcile)
    reconcile()
  })
}
