import { expect, it } from 'vitest'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import { BOT_ITEM_WAITING_IDLE_MS, type BotItem } from '../../shared/bots/bot-items'
import { createBotActiveWorkReader } from './bot-active-work-read'

const DAY = BOT_ITEM_WAITING_IDLE_MS
const now = 100 * DAY

function read(waiting: readonly BotItem[], prWatched: (items: readonly BotItem[]) => number[]) {
  const asked: number[][] = []
  const section = createBotActiveWorkReader()(
    'bot',
    {
      items: async (status, limit) => ({
        items: status === 'waiting' ? waiting.slice(0, limit) : [],
        counts: status === 'waiting' ? { waiting: waiting.length } : {}
      }),
      views: async (items) => [...items],
      prWatched: async (items) => {
        asked.push(items.map(({ number }) => number))
        return prWatched(items)
      },
      workers: async () => []
    },
    now
  )
  return { section, asked }
}

it('flags a Waiting row a day old with nothing linked, unless a PR watch will wake the bot', async () => {
  const waiting = [
    makeTestBotItem(1, { status: 'waiting', lastActivityAt: now - DAY }),
    makeTestBotItem(2, { status: 'waiting', lastActivityAt: now - DAY }),
    makeTestBotItem(3, { status: 'waiting', lastActivityAt: now - 1 })
  ]
  const { section, asked } = read(waiting, () => [2])
  const { idle, idleLookItems } = await section
  // Only the day-old ones can be idle, so only they are asked about.
  expect(asked).toEqual([[1, 2]])
  expect(idle).toEqual([{ number: 1, key: 'e10', chatId: 'chat-home', waiting: { uid: 'uid-1' } }])
  expect(idleLookItems?.map(({ number }) => number)).toEqual([1])
})

it('flags and forgets none when the PR-watch read fails, and skips it with no Waiting rows', async () => {
  const waiting = [makeTestBotItem(1, { status: 'waiting', lastActivityAt: now - DAY })]
  const failed = read(waiting, () => {
    throw new Error('busy')
  })
  const failedSection = await failed.section
  expect(failedSection.idle).toEqual([])
  // Not known as read either, so what a chat was told of it stays told.
  expect(failedSection.idleKnown?.has(1)).toBe(false)
  const none = read([], () => [])
  await none.section
  expect(none.asked).toEqual([])
})
