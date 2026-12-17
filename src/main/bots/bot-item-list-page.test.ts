import { expect, it } from 'vitest'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import { BOT_ITEM_DAY_MS, BOT_ITEM_LIMITS } from '../../shared/bots/bot-items'
import { readBotItemListPage } from './bot-item-list-page'
import type { BotItemListQuery } from './bot-items-list-read'
import type { BotItemRecord } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

it('pages tied stale items across a full batch of live work without skipping the lookahead', async () => {
  const store = BotItemsStore.open(':memory:')
  try {
    const actor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' } as const
    const old = Date.now() - 6 * BOT_ITEM_DAY_MS
    const add = (title: string, at: number) =>
      store.add(
        {
          ownerBotId: actor.botId,
          chatId: actor.chatId,
          source: { kind: 'home', title: null },
          title,
          status: 'working',
          links: []
        },
        actor,
        at
      )
    const second = store.get(add('Older stale', old).uid)!
    for (let i = 0; i < BOT_ITEM_LIMITS.listPageMax; i++) add('Live wait', old)
    const first = store.get(add('Newer stale', old).uid)!
    add('Fresh', Date.now())
    const sleeper = add('Snoozed', old)
    store.ownerSnooze(
      {
        items: [{ uid: sleeper.uid, othersLastEventId: sleeper.eventId! }],
        until: Date.now() + BOT_ITEM_DAY_MS
      },
      { kind: 'owner' }
    )
    const query: BotItemListQuery = { botId: actor.botId, statuses: ['working'], limit: 1 }
    const host = {
      store: () => ({ list: async (q: BotItemListQuery) => store.list(q) }),
      views: async (rows: readonly BotItemRecord[]) =>
        rows.map((row) =>
          makeTestBotItem(row.number, {
            lastActivityAt: row.lastActivityAt,
            snoozedUntil: row.snoozedUntil,
            status: row.status,
            links:
              row.title === 'Live wait'
                ? [{ kind: 'automation', ref: 'auto', name: 'Checks', active: true }]
                : []
          })
        )
    }
    const one = await readBotItemListPage(host, query, 5)
    expect(one.items.map((i) => i.number)).toEqual([first.number])
    expect(one.nextCursor).toBe(`${old}:${first.number}`)
    const two = await readBotItemListPage(
      host,
      { ...query, cursor: { at: old, number: first.number } },
      5
    )
    expect(two.items.map((i) => i.number)).toEqual([second.number])
    expect(two.nextCursor).toBeUndefined()
    expect(await readBotItemListPage(host, query, null)).toEqual({ items: [], counts: one.counts })
  } finally {
    store.dispose()
  }
})
