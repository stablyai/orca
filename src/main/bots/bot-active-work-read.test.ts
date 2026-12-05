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
  return read(createBotActiveWorkReader(), waiting, now, view, light)
}

function read(
  reader: ReturnType<typeof createBotActiveWorkReader>,
  waiting: readonly BotItem[],
  now: number,
  view: (item: BotItem) => BotItem,
  light: number[]
) {
  return reader(
    'bot',
    {
      items: async (status, limit, cursor, options) => {
        const listed = status === 'waiting' ? waiting : []
        const sign = options?.oldestFirst ? 1 : -1
        const order = (a: Pick<BotItem, 'lastActivityAt' | 'number'>, b: typeof a) =>
          sign * (a.lastActivityAt - b.lastActivityAt || a.number - b.number)
        const page = listed
          .filter(
            (item) =>
              !cursor || order(item, { lastActivityAt: cursor.at, number: cursor.number }) > 0
          )
          .toSorted(order)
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

it('reads the oldest past the rows a page at a time, within its bound', async () => {
  const now = 100 * DAY
  // 412 Waiting items a day old or more: the newest 12 are rows; past them, one page of the oldest
  // is read, and its oldest 12 idle ones kept.
  const waiting = Array.from({ length: 412 }, (_, i) =>
    makeTestBotItem(i + 1, { status: 'waiting', lastActivityAt: now - (2 + i) * DAY })
  )
  const light: number[] = []
  const section = await readWaiting(waiting, now, (item) => item, light)
  expect(light).toEqual(Array.from({ length: 50 }, (_, i) => 412 - i))
  expect(section.idle?.map(({ number }) => number)).toEqual([
    ...Array.from({ length: 12 }, (_, i) => i + 1),
    ...Array.from({ length: 12 }, (_, i) => 412 - i)
  ])
  // With waits on the oldest 200, later reads page on until they reach the idle ones.
  const waited = waiting.map((item) =>
    item.number > 212
      ? { ...item, links: [{ kind: 'automation' as const, ref: 'a', name: 'CI', active: true }] }
      : item
  )
  const reader = createBotActiveWorkReader()
  const idleOnly: number[][] = []
  for (let turn = 0; turn < 5; turn += 1) {
    const section = await read(reader, waited, now + turn * 16_000, (item) => item, [])
    idleOnly.push(section.idle!.map(({ number }) => number).filter((number) => number > 12))
  }
  expect(idleOnly).toEqual([[], [], [], [], Array.from({ length: 12 }, (_, i) => 212 - i)])
})

it('resumes where the last idle read stopped, so later idle items come up too', async () => {
  const now = 100 * DAY
  const waiting = Array.from({ length: 36 }, (_, i) =>
    makeTestBotItem(i + 1, { status: 'waiting', lastActivityAt: now - (2 + i) * DAY })
  )
  const reader = createBotActiveWorkReader()
  const idleOnly = async (at: number) =>
    (await read(reader, waiting, at, (item) => item, []))
      .idle!.map(({ number }) => number)
      .filter((number) => number > 12)
  // 24 past the rows: the oldest 12, then the 12 after them, then from the oldest again.
  expect(await idleOnly(now)).toEqual(Array.from({ length: 12 }, (_, i) => 36 - i))
  expect(await idleOnly(now + 16_000)).toEqual(Array.from({ length: 12 }, (_, i) => 24 - i))
  expect(await idleOnly(now + 32_000)).toEqual(Array.from({ length: 12 }, (_, i) => 36 - i))
})

it.each([
  [16_000, [13]],
  [31_000, []]
])('has a read that ended late only while it is fresh (%i ms on)', async (later, said) => {
  const now = 100 * DAY
  const waiting = Array.from({ length: 13 }, (_, i) =>
    makeTestBotItem(i + 1, { status: 'waiting', lastActivityAt: now - (2 + i) * DAY })
  )
  let release = (): void => {}
  let woken = false
  const slow = new Promise<void>((resolve) => {
    release = resolve
  })
  const reader = createBotActiveWorkReader()
  const reads = (at: number) =>
    reader(
      'bot',
      {
        items: async (status, limit) => ({
          items: status === 'waiting' ? waiting.slice(0, limit) : [],
          counts: status === 'waiting' ? { waiting: waiting.length } : {}
        }),
        views: async (items) => items,
        wakeViews: async (items) => {
          if (!woken) {
            await slow
            return items
          }
          // Since the late read, the bot linked a wait to each.
          return items.map((item) => ({
            ...item,
            links: [{ kind: 'automation' as const, ref: 'a1', name: 'CI', active: true }]
          }))
        },
        workers: async () => []
      },
      at
    )
  const idleOnly = async (at: number) =>
    (await reads(at)).idle!.map(({ number }) => number).filter((number) => number > 12)
  expect(await idleOnly(now)).toEqual([])
  release()
  await new Promise((resolve) => setTimeout(resolve, 0))
  woken = true
  expect(await idleOnly(now + later)).toEqual(said)
})
