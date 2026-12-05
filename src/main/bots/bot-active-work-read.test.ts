import { expect, it } from 'vitest'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import { BOT_ITEM_WAITING_IDLE_MS, type BotItem } from '../../shared/bots/bot-items'
import { createBotActiveWorkReader } from './bot-active-work-read'

const DAY = BOT_ITEM_WAITING_IDLE_MS

it('finds a Waiting item idle a day behind newer waits, without listing it as a row', async () => {
  const now = 100 * DAY
  const waitingOn = (number: number, lastActivityAt: number) =>
    makeTestBotItem(number, {
      status: 'waiting',
      lastActivityAt,
      links: [{ kind: 'automation', ref: `a${number}`, name: 'CI', active: true }]
    })
  // 12 fresh Waiting items and 15 a day old or more, all with active waits, then one older with
  // nothing linked: past the newest read.
  const waiting: BotItem[] = [
    ...Array.from({ length: 12 }, (_, i) => waitingOn(100 + i, now - i)),
    ...Array.from({ length: 15 }, (_, i) => waitingOn(200 + i, now - DAY - i)),
    makeTestBotItem(3, { status: 'waiting', lastActivityAt: now - 5 * DAY })
  ]
  const light: number[] = []
  const section = await readWaiting(waiting, now, (item) => item, light)
  // Only the day-old ones the newest read left out take the light view.
  expect(light.toSorted((a, b) => a - b)).toEqual([
    3,
    ...Array.from({ length: 15 }, (_, i) => 200 + i)
  ])
  expect(section.idle).toEqual([{ number: 3, key: 'e10', chatId: 'chat-home', waiting: true }])
  expect(section.idleLookItems?.map(({ number }) => number)).toEqual([3])
  // The rows stay the newest 12; the day-old ones only count toward "N more".
  expect(section.text).toContain('#100 waiting')
  expect(section.text).not.toMatch(/#(3|2\d\d) waiting/)
  expect(section.text).toContain('(16 more:')

  // Moved on between the list and the view: left to the next turn.
  const moved = await readWaiting(waiting, now, (item) =>
    item.number === 3 ? { ...item, status: 'working' } : item
  )
  expect(moved.idle).toEqual([])
})

function readWaiting(
  waiting: readonly BotItem[],
  now: number,
  view = (item: BotItem) => item,
  light: number[] = []
) {
  return createBotActiveWorkReader()(
    'bot',
    {
      items: async (status, limit, _cursor, oldestFirst) => {
        const listed = status === 'waiting' ? waiting : []
        const page = listed
          .toSorted((a, b) => (oldestFirst ? 1 : -1) * (a.lastActivityAt - b.lastActivityAt))
          .slice(0, limit)
        return { items: page, counts: status === 'waiting' ? { waiting: listed.length } : {} }
      },
      views: async (items) => items.map(view),
      wakeViews: async (items) => {
        light.push(...items.map(({ number }) => number))
        return items.map(view)
      },
      workers: async () => []
    },
    now
  )
}

it('notes at most a row budget of them a turn, oldest first', async () => {
  const now = 100 * DAY
  const waiting = Array.from({ length: 30 }, (_, i) =>
    makeTestBotItem(i + 1, { status: 'waiting', lastActivityAt: now - (2 + i) * DAY })
  )
  const section = await readWaiting(waiting, now)
  expect(section.idle?.map(({ number }) => number)).toEqual([
    // The newest 12 are rows; of the 18 read only for the note, the oldest 12.
    ...Array.from({ length: 12 }, (_, i) => i + 1),
    ...Array.from({ length: 12 }, (_, i) => 30 - i)
  ])
})
