import { expect, it } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { BOT_ITEM_NO_FILTER } from '../../../../shared/bots/bot-item-groups'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import type { BotItemsClosedPage } from './items/use-bot-items-shown-list'
import {
  ClosedPageCancelled,
  closedOpening,
  ClosedStep,
  createClosedPages,
  NO_CLOSED_READER
} from './items/bot-items-closed-pages'
import { runGroupClosedPageLoad, type PagedOwner } from './bot-group-closed-page-load'

const reader = { ...createClosedPages(NO_CLOSED_READER), filter: BOT_ITEM_NO_FILTER }
reader.mount()

it.each(['before', 'after'])('keeps the last page if a peer fails %s leaving', async (when) => {
  const local = makeTestBot()
  const paired = stampBotHost('runtime:away', local)
  const left = Promise.withResolvers<BotItemsClosedPage>()
  const remaining = Promise.withResolvers<BotItemsClosedPage>()
  const activeLoads = new Set<() => void>()
  const pagedOwners = new Map<string, PagedOwner>()
  const members = new Map([local, paired].map((bot) => [botRefKey(bot), botRefKey(bot)]))
  const page = runGroupClosedPageLoad({
    shownReads: [paired, local].map((bot) => ({
      bot,
      scopeKey: botRefKey(bot),
      list: {
        closedReader: reader,
        items: [],
        loadMoreClosed: () => (bot === paired ? left : remaining).promise
      }
    })),
    memberClosed: () => ({ closed: [], more: true, end: null }),
    current: () => ({ memberScopes: members, owners: new Map() }),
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
    leave()
  }
  members.set(botRefKey(paired), botRefKey(paired))
  activeLoads.forEach((reconcile) => reconcile())
  const item = makeTestBotItem(1, { status: 'done' })
  remaining.resolve({ items: [item], more: false })
  await expect(page).resolves.toEqual({ items: [item], more: false })
  expect(pagedOwners.get('uid-1')?.bot).toBe(local)
  expect(activeLoads.size).toBe(0)
})

it('merges a page overlapping the refreshed member tail by UID', async () => {
  const bot = makeTestBot()
  const tail = makeTestBotItem(51, { status: 'done', lastActivityAt: 2 })
  const next = makeTestBotItem(52, { status: 'done', lastActivityAt: 1 })
  const page = await runGroupClosedPageLoad({
    shownReads: [
      {
        bot,
        scopeKey: botRefKey(bot),
        list: {
          closedReader: reader,
          items: [tail],
          loadMoreClosed: async () => ({ items: [tail, next], more: false })
        }
      }
    ],
    memberClosed: () => ({ closed: [tail], more: true, end: { at: 2, number: 51 } }),
    current: () => ({
      memberScopes: new Map([[botRefKey(bot), botRefKey(bot)]]),
      owners: new Map()
    }),
    activeLoads: new Set(),
    pagedOwners: new Map()
  })
  expect(page.items.map((item) => item.uid)).toEqual(['uid-51', 'uid-52'])
})

it.each(['scope', 'lease', 'failure'])(
  'cancels a settled member’s stale %s while its peer reads',
  async (change) => {
    const first = makeTestBot({ id: 'one' })
    const peer = makeTestBot({ id: 'two' })
    const members = [first, peer]
    const scopes = new Map(members.map((bot) => [botRefKey(bot), 'room']))
    const settled = Promise.withResolvers<BotItemsClosedPage>()
    const pending = Promise.withResolvers<BotItemsClosedPage>()
    const pagedOwners = new Map<string, PagedOwner>()
    let live = true
    const page = runGroupClosedPageLoad({
      shownReads: members.map((bot) => ({
        bot,
        scopeKey: 'room',
        list: {
          items: [],
          closedReader: { ...reader, live: () => bot === peer || live },
          loadMoreClosed: () => (bot === first ? settled : pending).promise
        }
      })),
      memberClosed: () => ({ closed: [], more: true, end: null }),
      current: () => ({ memberScopes: scopes, owners: new Map() }),
      activeLoads: new Set(),
      pagedOwners
    })
    await Promise.resolve()
    if (change === 'failure') {
      settled.reject(new Error('stale failure'))
    } else {
      settled.resolve({ items: [makeTestBotItem(1, { status: 'done' })], more: false })
    }
    await Promise.resolve()
    if (change === 'lease') {
      live = false
    } else {
      scopes.set(botRefKey(first), 'other')
    }
    pending.resolve({ items: [], more: false })
    await expect(page).rejects.toBeInstanceOf(ClosedPageCancelled)
    expect(pagedOwners.size).toBe(0)
  }
)

it('excludes a stale Closed page when a hidden member reopens its UID during the load', async () => {
  const old = makeTestBot()
  const next = makeTestBot({ id: 'next' })
  const stale = makeTestBotItem(9, { status: 'done' })
  const newer = makeTestBotItem(9, { version: 2 })
  const memberScopes = new Map([old, next].map((bot) => [botRefKey(bot), botRefKey(bot)]))
  const owners = new Map()
  const pagedOwners = new Map<string, PagedOwner>()
  const page = runGroupClosedPageLoad({
    shownReads: [
      {
        bot: old,
        scopeKey: botRefKey(old),
        list: {
          items: [],
          closedReader: reader,
          loadMoreClosed: async () => ({ items: [stale], more: false })
        }
      }
    ],
    memberClosed: () => ({ closed: [], more: true }),
    current: () => ({ memberScopes, owners }),
    activeLoads: new Set(),
    pagedOwners
  })
  owners.set('uid-9', { bot: next, item: newer })
  expect((await page).items).toEqual([])
  expect(pagedOwners.has('uid-9')).toBe(false)
})

it('registers a winning row from a refreshed bot object and never caches a superseded page', async () => {
  const bot = makeTestBot()
  const key = botRefKey(bot)
  const old = makeTestBotItem(2, { status: 'done' })
  const updated = { ...old, version: 2 }
  const removed = makeTestBotItem(3, { status: 'done' })
  const read = { items: [old], counts: {}, seenEventId: 'e1', nextClosedCursor: '0:2' }
  const sources = [{ key, memberKey: key, read, seenEventId: 'e1', landed: true }]
  const step = new ClosedStep(closedOpening(sources, new Set(['uid-2']), 1000), sources)
  const pagedOwners = new Map<string, PagedOwner>()
  const page = await runGroupClosedPageLoad({
    shownReads: [
      {
        bot,
        scopeKey: key,
        list: {
          closedReader: { ...reader, snapshot: () => read },
          items: [old],
          loadMoreClosed: async () => ({ items: [removed], more: false })
        }
      }
    ],
    memberClosed: () => ({ closed: [old], more: true }),
    current: () => ({
      memberScopes: new Map([[key, key]]),
      owners: new Map([['uid-2', { bot: { ...bot }, item: updated }]])
    }),
    step,
    activeLoads: new Set(),
    pagedOwners
  })
  expect(step.ordered(page.items)).toEqual([updated])
  expect(pagedOwners.size).toBe(0)
})
