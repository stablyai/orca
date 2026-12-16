import { expect, it } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import type { BotItemsClosedPage } from './items/use-bot-items-shown-list'
import { runGroupClosedPageLoad } from './bot-group-closed-page-load'

it('a drained Closed page cannot rejoin an outstanding merge when its member returns', async () => {
  const local = makeTestBot()
  const paired = stampBotHost('runtime:away', local)
  const left = Promise.withResolvers<BotItemsClosedPage>()
  const remaining = Promise.withResolvers<BotItemsClosedPage>()
  const activeLoads = new Set<() => void>()
  const pagedOwners = new Map<string, typeof local>()
  const members = new Set([botRefKey(local), botRefKey(paired)])
  const page = runGroupClosedPageLoad({
    shownReads: [paired, local].map((bot) => ({
      bot,
      list: {
        closedEnded: false,
        items: [],
        loadMoreClosed: () => (bot === paired ? left : remaining).promise
      }
    })),
    memberClosed: () => ({ closed: [], more: true, endAt: null }),
    memberKeysRef: { current: members },
    mountedRef: { current: true },
    activeLoads,
    pagedOwners
  })
  await Promise.resolve()
  members.delete(botRefKey(paired))
  activeLoads.forEach((reconcile) => reconcile())
  left.reject(new Error('unsubscribed'))
  await Promise.resolve()
  members.add(botRefKey(paired))
  activeLoads.forEach((reconcile) => reconcile())
  const item = makeTestBotItem(1, { status: 'done' })
  remaining.resolve({ items: [item], more: false })
  await expect(page).resolves.toEqual({ items: [item], more: false })
  expect([...pagedOwners]).toEqual([['uid-1', local]])
  expect(activeLoads.size).toBe(0)
})
