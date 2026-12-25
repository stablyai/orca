// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { groupBotItems } from '../../../../../shared/bots/bot-item-groups'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import { scopedBotItemsReadKey } from '../items/bot-items-kept-cache'
import { useBotItemWalk } from '../items/use-bot-item-walk'
import type { BotItemsClosedPage } from '../items/use-bot-items-shown-list'
import {
  groupClosedReports,
  runGroupClosedPageLoad,
  type GroupClosedMemberRead
} from './bot-group-closed-page-load'
import { useGroupPagedClosedItems } from './bot-group-items-scope'

afterEach(cleanup)

function member(
  bot: GroupClosedMemberRead['bot'],
  scopeKey: string,
  page: Promise<BotItemsClosedPage> | null,
  items: BotItem[] = []
): GroupClosedMemberRead {
  return {
    bot,
    scopeKey,
    itemsFresh: true,
    retryItems: null,
    list: {
      read: { items, counts: {}, seenEventId: 'e1', nextClosedCursor: page ? '30:4' : undefined },
      loadMoreClosed: page ? () => page : null
    }
  }
}

function memberClosed({ list }: GroupClosedMemberRead) {
  return {
    closed: list.read?.items ?? [],
    more: Boolean(list.loadMoreClosed),
    endAt: list.loadMoreClosed ? 30 : null
  }
}

it.each(['before', 'after'])('keeps the last page if a peer fails %s leaving', async (when) => {
  const local = makeTestBot()
  const paired = stampBotHost('runtime:away', local)
  const left = Promise.withResolvers<BotItemsClosedPage>()
  const remaining = Promise.withResolvers<BotItemsClosedPage>()
  const activeLoads = new Set<() => void>()
  const pagedOwners = new Map<string, typeof local>()
  const members = new Map([local, paired].map((bot) => [botRefKey(bot), botRefKey(bot)]))
  const reads = [paired, local].map((bot) =>
    member(bot, botRefKey(bot), (bot === paired ? left : remaining).promise)
  )
  const page = runGroupClosedPageLoad({
    memberClosed,
    current: () => groupClosedReports(members, reads, null),
    keepRetry: () => {},
    activeLoads,
    pagedOwners
  })
  await Promise.resolve()
  const leave = () => {
    members.delete(botRefKey(paired))
    activeLoads.forEach((reconcile) => reconcile())
  }
  if (when === 'after') {
    leave()
  }
  left.reject(new Error('unsubscribed'))
  await Promise.resolve()
  if (when === 'before') {
    // Let the error reconcile while the surviving member's last page is still pending.
    await Promise.resolve()
    leave()
  }
  members.set(botRefKey(paired), botRefKey(paired))
  activeLoads.forEach((reconcile) => reconcile())
  const item = makeTestBotItem(1, { status: 'done' })
  remaining.resolve({ items: [item], more: false })
  await expect(page).resolves.toEqual({ items: [item], more: false })
  expect([...pagedOwners]).toEqual([['uid-1', local]])
  expect(activeLoads.size).toBe(0)
})

it('merges refreshed local rows before the paired member’s final page when a thread joins', async () => {
  const local = makeTestBot()
  const paired = stampBotHost('runtime:away', local)
  const bots = [local, paired]
  const scopes = new Map([
    [botRefKey(local), scopedBotItemsReadKey(local, ['room'], 'default')],
    [botRefKey(paired), scopedBotItemsReadKey(paired, null, 'default')]
  ])
  const settled = Promise.withResolvers<BotItemsClosedPage>()
  const pending = Promise.withResolvers<BotItemsClosedPage>()
  const pagedOwners = new Map<string, (typeof bots)[number]>()
  const activeLoads = new Set<() => void>()
  const reads = bots.map((bot) =>
    member(bot, scopes.get(botRefKey(bot))!, (bot === local ? settled : pending).promise)
  )
  const page = runGroupClosedPageLoad({
    memberClosed,
    current: () => groupClosedReports(scopes, reads, null),
    keepRetry: () => {},
    activeLoads,
    pagedOwners
  })
  await Promise.resolve()
  const localRow = makeTestBotItem(3, { status: 'done', lastActivityAt: 20 })
  settled.resolve({ items: [localRow, makeTestBotItem(1, { status: 'done' })], more: false })
  await Promise.resolve()
  const scope = scopedBotItemsReadKey(local, ['room', 'new-thread'], 'default')
  scopes.set(botRefKey(local), scope)
  activeLoads.forEach((reconcile) => reconcile())
  const item = makeTestBotItem(2, { status: 'done', lastActivityAt: 10 })
  pending.resolve({ items: [item], more: false })
  await Promise.resolve()
  const fresh = { ...localRow, title: 'Refreshed' }
  const newlyClosed = makeTestBotItem(4, { status: 'done', lastActivityAt: 40 })
  reads[0] = { ...member(local, scope, null, [newlyClosed]), itemsFresh: false }
  activeLoads.forEach((reconcile) => reconcile())
  reads[0] = member(local, scope, null, [newlyClosed, fresh])
  activeLoads.forEach((reconcile) => reconcile())
  await expect(page).resolves.toEqual({ items: [fresh, item], more: false })
  expect(activeLoads.size).toBe(0)
  expect(pagedOwners).toEqual(
    new Map([
      ['uid-2', paired],
      ['uid-3', local]
    ])
  )
})

it.each([false, true])(
  'waits for a missing selected member and preserves the final paired page (refresh failed: %s)',
  async (fails) => {
    const local = makeTestBot()
    const paired = stampBotHost('runtime:away', local)
    const hidden = makeTestBot({ id: 'other' })
    const oldScope = scopedBotItemsReadKey(local, ['room'], 'default')
    const newScope = scopedBotItemsReadKey(local, ['room', 'thread'], 'default')
    const pairedScope = scopedBotItemsReadKey(paired, null, 'default')
    const pending = Promise.withResolvers<BotItemsClosedPage>()
    const remote = member(paired, pairedScope, pending.promise)
    const filter = { view: 'group' as const, botIds: [local.id], needsYou: false }
    const { result, rerender } = renderHook(
      ({ scope, reads }) =>
        useGroupPagedClosedItems(
          reads,
          new Map([
            [botRefKey(local), scope],
            [botRefKey(paired), pairedScope],
            [botRefKey(hidden), 'hidden']
          ]),
          filter,
          new Map(),
          memberClosed
        ),
      {
        initialProps: { scope: oldScope, reads: [member(local, oldScope, pending.promise), remote] }
      }
    )
    rerender({ scope: newScope, reads: [remote] })
    let page = result.current.loadMoreClosed!()
    const last = makeTestBotItem(2, { status: 'done', lastActivityAt: 10 })
    await act(async () => pending.resolve({ items: [last], more: false }))
    const spent = member(paired, pairedScope, null)
    const older = makeTestBotItem(3, { status: 'done', lastActivityAt: 30 })
    const newer = makeTestBotItem(5, { status: 'done', lastActivityAt: 30 })
    const fresh = member(local, newScope, null, [newer, older])
    const seed = { ...member(local, newScope, null), itemsFresh: false }
    rerender({ scope: newScope, reads: [seed, spent] })
    if (fails) {
      const resumed = Promise.withResolvers<GroupClosedMemberRead>()
      const failed = { ...seed, retryItems: () => resumed.resolve(fresh) }
      rerender({ scope: newScope, reads: [failed, spent] })
      await expect(page).rejects.toThrow('group_closed_page_refresh_failed')
      act(() => {
        page = result.current.loadMoreClosed!()
      })
      rerender({ scope: newScope, reads: [{ ...failed }, spent] })
      rerender({ scope: newScope, reads: [await resumed.promise, spent] })
    } else {
      rerender({ scope: newScope, reads: [fresh, spent] })
    }
    await expect(page).resolves.toEqual({ items: [older, last], more: false })
    expect(result.current.botOfUid(last.uid)).toEqual(paired)
    expect(result.current.loadMoreClosed).toBeNull()
  }
)

it.each(['unchanged', 'closure before step', 'closure during step'])(
  'reaches the original 51st row in one step from a kept page (%s)',
  async (change) => {
    const bot = makeTestBot()
    const key = botRefKey(bot)
    const closed = (n: number) => makeTestBotItem(n, { status: 'done', lastActivityAt: 30 })
    const kept = Array.from({ length: 50 }, (_, index) => closed(53 - index))
    const warm = {
      ...member(bot, key, Promise.resolve({ items: [], more: false }), kept),
      itemsFresh: false
    }
    const { result, rerender } = renderHook(
      (read: GroupClosedMemberRead) => {
        const paging = useGroupPagedClosedItems(
          [read],
          new Map([[key, key]]),
          { view: 'group', botIds: null, needsYou: false },
          new Map(),
          memberClosed
        )
        return useBotItemWalk(
          {
            ...paging,
            groups: groupBotItems(memberClosed(read).closed, null, 100, ''),
            closedTotal: 51,
            closedEnded: !read.list.loadMoreClosed
          },
          change
        )
      },
      { initialProps: warm }
    )
    act(() => result.current.open('uid-4'))
    expect(result.current.place).toEqual({ index: 50, total: 51 })
    if (change !== 'closure before step') {
      act(() => result.current.step(1))
    }
    await act(async () => {
      if (change === 'unchanged') {
        rerender(member(bot, key, Promise.resolve({ items: [closed(3)], more: false }), kept))
      } else {
        rerender(member(bot, key, null, [closed(54), ...kept, closed(3)]))
      }
    })
    if (change === 'closure before step') {
      await act(async () => result.current.step(1))
    }
    expect(result.current.uid).toBe('uid-3')
    expect(result.current.place).toEqual({ index: 51, total: 51 })
  }
)

it.each(['view', 'walk'])('leaves a saved group retry behind on a new %s', async (change) => {
  const first = stampBotHost('runtime:one', makeTestBot())
  const second = stampBotHost('runtime:two', makeTestBot())
  const scopes = new Map([first, second].map((bot) => [botRefKey(bot), botRefKey(bot)]))
  const page = (n: number) =>
    member(
      first,
      botRefKey(first),
      Promise.resolve({
        items: [makeTestBotItem(n, { status: 'done' })],
        more: false
      })
    )
  const other = member(second, botRefKey(second), null)
  const failed = { ...other, itemsFresh: false, retryItems: () => {} }
  const { result, rerender } = renderHook(
    ({ reads, everywhere }) =>
      useGroupPagedClosedItems(
        reads,
        scopes,
        { view: everywhere ? 'all' : 'group', botIds: null, needsYou: false },
        new Map(),
        memberClosed
      ),
    { initialProps: { reads: [page(2), failed], everywhere: false } }
  )
  const load = () => {
    const paging = result.current
    return change === 'view'
      ? paging.loadMoreClosed!()
      : paging.closedWalk.load(paging.closedWalk.capture(), [])
  }
  await act(async () => {
    await expect(load()).rejects.toThrow('group_closed_page_refresh_failed')
  })
  rerender({ reads: [page(1), other], everywhere: change === 'view' })
  expect((await load()).items.map((item) => item.uid)).toEqual(['uid-1'])
})
