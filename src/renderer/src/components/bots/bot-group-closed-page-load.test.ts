import { expect, it } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import {
  acquireActiveScopedBotItemsRead,
  scopedBotItemsReadKey
} from './items/bot-items-kept-cache'
import type { BotItemsClosedPage } from './items/use-bot-items-shown-list'
import { runGroupClosedPageLoad } from './bot-group-closed-page-load'

it.each(['before', 'after'])('keeps the last page if a peer fails %s leaving', async (when) => {
  const local = makeTestBot()
  const paired = stampBotHost('runtime:away', local)
  const left = Promise.withResolvers<BotItemsClosedPage>()
  const remaining = Promise.withResolvers<BotItemsClosedPage>()
  const activeLoads = new Set<() => void>()
  const pagedOwners = new Map<string, typeof local>()
  const members = new Map([local, paired].map((bot) => [botRefKey(bot), botRefKey(bot)]))
  const page = runGroupClosedPageLoad({
    shownReads: [paired, local].map((bot) => ({
      bot,
      scopeKey: botRefKey(bot),
      list: {
        loadMoreClosed: () => (bot === paired ? left : remaining).promise
      }
    })),
    memberClosed: () => ({ closed: [], more: true, endAt: null }),
    current: () => members,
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
  const page = runGroupClosedPageLoad({
    shownReads: bots.map((bot) => ({
      bot,
      scopeKey: scopes.get(botRefKey(bot))!,
      list: { loadMoreClosed: () => (bot === local ? settled : pending).promise }
    })),
    memberClosed: () => ({ closed: [], more: true, endAt: null }),
    current: () => scopes,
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
  const lease = acquireActiveScopedBotItemsRead(botRefKey(local), scope, null)
  lease.update({ items: [fresh], counts: { done: 1 }, seenEventId: 'e1' })
  activeLoads.forEach((reconcile) => reconcile())
  lease.release(null)
  await expect(page).resolves.toEqual({ items: [fresh, item], more: false })
  expect(activeLoads.size).toBe(0)
  expect(pagedOwners).toEqual(
    new Map([
      ['uid-2', paired],
      ['uid-3', local]
    ])
  )
})
