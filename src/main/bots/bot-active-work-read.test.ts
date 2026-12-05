import { expect, it } from 'vitest'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import { BOT_ITEM_WAITING_IDLE_MS, type BotItem } from '../../shared/bots/bot-items'
import { createBotActiveWorkReader } from './bot-active-work-read'

const DAY = BOT_ITEM_WAITING_IDLE_MS

it('finds a Waiting item idle a day behind any number of waits, without listing it as a row', async () => {
  const now = 100 * DAY
  const waitingOn = (number: number, lastActivityAt: number) =>
    makeTestBotItem(number, {
      status: 'waiting',
      lastActivityAt,
      links: [{ kind: 'automation', ref: `a${number}`, name: 'CI', active: true }]
    })
  // 12 fresh Waiting items and 15 a day old or more, all with active waits, then one older with
  // nothing linked: past both the newest read and any one page of a dozen.
  const waiting: BotItem[] = [
    ...Array.from({ length: 12 }, (_, i) => waitingOn(100 + i, now - i)),
    ...Array.from({ length: 15 }, (_, i) => waitingOn(200 + i, now - DAY - i)),
    makeTestBotItem(3, { status: 'waiting', lastActivityAt: now - 5 * DAY })
  ]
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
  expect(section.idle).toEqual([{ number: 3, key: 'e10', chatId: 'chat-home', waiting: true }])
  expect(section.idleLookItems?.map(({ number }) => number)).toEqual([3])
  // The rows stay the newest 12; the day-old ones only count toward "N more".
  expect(section.text).toContain('#100 waiting')
  expect(section.text).not.toMatch(/#(3|2\d\d) waiting/)
  expect(section.text).toContain('(16 more:')
})
