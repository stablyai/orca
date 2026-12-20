// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import {
  getLiveItem,
  getTakenAnswer,
  isLiveItemFresh,
  liveItemKey,
  rememberTakenAnswer,
  rereadLiveItem,
  subscribeLiveItem
} from './bot-item-live-cache'

const bot = { hostId: 'local', id: 'bot-1' } as const

// Each read waits here until the test lands or fails it.
type Read = { land: (item: Partial<BotItem>) => void; fail: () => void }
const host = vi.hoisted((): { reads: Read[] } => ({ reads: [] }))

vi.mock('@/components/bots/items/use-bot-items', () => ({
  showBotItem: () =>
    new Promise((resolve, reject) =>
      host.reads.push({
        land: (item) => resolve({ item, events: [] }),
        fail: () => reject(new Error('offline'))
      })
    )
}))

const waitingOn = (waitingAsk: string, lastEventId = waitingAsk): Partial<BotItem> => ({
  status: 'needs_you',
  waitingAsk,
  lastEventId
})
const answered = (lastEventId: string): Partial<BotItem> => ({ status: 'working', lastEventId })

async function settle(end: (read: Read) => void): Promise<void> {
  const read = host.reads.shift()
  expect(read).toBeDefined()
  end(read!)
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  host.reads = []
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

it('takes no answer on a kept item until its reread lands, nor after one that fails', async () => {
  const key = liveItemKey(bot, 'kept')
  const leave = subscribeLiveItem(bot, 'kept', () => {})
  expect(isLiveItemFresh(key)).toBe(false)
  await settle((read) => read.land(waitingOn('e4')))
  expect(isLiveItemFresh(key)).toBe(true)
  leave()

  const row = vi.fn()
  const leaveAgain = subscribeLiveItem(bot, 'kept', row)
  expect(getLiveItem(key)?.waitingAsk).toBe('e4')
  expect(isLiveItemFresh(key)).toBe(false)
  await settle((read) => read.fail())
  expect(isLiveItemFresh(key)).toBe(false)
  leaveAgain()

  subscribeLiveItem(bot, 'kept', row)
  await settle((read) => read.land(waitingOn('e4')))
  expect(isLiveItemFresh(key)).toBe(true)
  // The same item read again still tells the row it may answer.
  expect(row).toHaveBeenCalledTimes(1)
})

it('does not count a read that was under way when the row left', async () => {
  const key = liveItemKey(bot, 'under-way')
  subscribeLiveItem(bot, 'under-way', () => {})()
  subscribeLiveItem(bot, 'under-way', () => {})
  await settle((read) => read.land(waitingOn('e4')))
  expect(isLiveItemFresh(key)).toBe(false)
  await settle((read) => read.land(waitingOn('e6')))
  expect(isLiveItemFresh(key)).toBe(true)
})

it('takes no answer between a refusal and the read it causes', async () => {
  const key = liveItemKey(bot, 'refused')
  subscribeLiveItem(bot, 'refused', () => {})
  await settle((read) => read.land(waitingOn('e4')))
  rereadLiveItem(bot, 'refused')
  expect(isLiveItemFresh(key)).toBe(false)
  await settle((read) => read.land(waitingOn('e6')))
  expect(isLiveItemFresh(key)).toBe(true)
})

it('keeps a taken answer through older reads, and drops it once a read shows its ask ended', async () => {
  const key = liveItemKey(bot, 'taken')
  const row = vi.fn()
  subscribeLiveItem(bot, 'taken', row)
  await settle((read) => read.land(waitingOn('e4')))
  row.mockClear()
  rememberTakenAnswer(bot, 'taken', 'e4', 'CSV')
  expect(row).toHaveBeenCalledTimes(1)

  rereadLiveItem(bot, 'taken')
  await settle((read) => read.land(waitingOn('e4', 'e5')))
  expect(getTakenAnswer(key, 'e4')).toBe('CSV')
  rereadLiveItem(bot, 'taken')
  await settle((read) => read.land(answered('e6')))
  expect(getTakenAnswer(key, 'e4')).toBeNull()

  // A reply that lands after that read, or for an item no chat row has read, leaves nothing.
  rememberTakenAnswer(bot, 'taken', 'e4', 'CSV')
  expect(getTakenAnswer(key, 'e4')).toBeNull()
  rememberTakenAnswer(bot, 'unread', 'e4', 'CSV')
  expect(getTakenAnswer(liveItemKey(bot, 'unread'), 'e4')).toBeNull()
})
