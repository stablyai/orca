import { expect, it } from 'vitest'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import { BOT_ITEM_WAITING_IDLE_MS, type BotItem } from '../../shared/bots/bot-items'
import { createBotActiveWorkReader } from './bot-active-work-read'

it('finds a Waiting item idle a day even when newer Waiting items fill the read', async () => {
  const now = 100 * BOT_ITEM_WAITING_IDLE_MS
  // 12 fresh Waiting items with active waits, then one older with nothing linked.
  const fresh = Array.from({ length: 12 }, (_, i) =>
    makeTestBotItem(100 + i, {
      status: 'waiting',
      lastActivityAt: now - i,
      links: [{ kind: 'automation', ref: `a${i}`, name: 'CI', active: true }]
    })
  )
  const stale = makeTestBotItem(7, {
    status: 'waiting',
    lastActivityAt: now - 2 * BOT_ITEM_WAITING_IDLE_MS
  })
  const waiting: BotItem[] = [...fresh, stale]
  const read = createBotActiveWorkReader()
  const section = await read(
    'bot',
    {
      items: async (status, limit, cursor) => {
        const listed = status === 'waiting' ? waiting : []
        const page = listed
          .filter(
            (item) =>
              !cursor ||
              item.lastActivityAt < cursor.at ||
              (item.lastActivityAt === cursor.at && item.number < cursor.number)
          )
          .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt)
          .slice(0, limit)
        return { items: page, counts: status === 'waiting' ? { waiting: listed.length } : {} }
      },
      views: async (items) => items,
      workers: async () => []
    },
    now
  )
  expect(section.idle).toEqual([{ number: 7, key: 'e10', chatId: 'chat-home', waiting: true }])
  expect(section.idleLookItems?.map(({ number }) => number)).toEqual([7])
  // Read twice, counted once: nothing is left over for "N more" beyond the 12 rows shown.
  expect(section.text).toContain('(1 more:')
})
