// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import type { BotItem } from '#shared/bots/items/bot-items'
import {
  getLiveItem,
  getTakenAnswer,
  hasLiveItemReadFailed,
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

let leaves: (() => void)[] = []
function showRow(uid: string, listener: () => void = () => {}): () => void {
  const leave = subscribeLiveItem(bot, uid, listener)
  leaves.push(leave)
  return leave
}

afterEach(() => {
  leaves.forEach((leave) => leave())
  leaves = []
})

beforeEach(() => {
  host.reads = []
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

it('takes no answer on a kept item until its reread lands, nor after one that fails', async () => {
  const key = liveItemKey(bot, 'kept')
  const leave = showRow('kept')
  expect(isLiveItemFresh(key)).toBe(false)
  await settle((read) => read.land(waitingOn('e4')))
  expect(isLiveItemFresh(key)).toBe(true)
  leave()

  const row = vi.fn()
  const leaveAgain = showRow('kept', row)
  expect(getLiveItem(key)?.waitingAsk).toBe('e4')
  expect(isLiveItemFresh(key)).toBe(false)
  await settle((read) => read.fail())
  expect(isLiveItemFresh(key)).toBe(false)
  leaveAgain()

  showRow('kept', row)
  await settle((read) => read.land(waitingOn('e4')))
  expect(isLiveItemFresh(key)).toBe(true)
  // Told of the failure, and that the same item read again may take an answer.
  expect(row).toHaveBeenCalledTimes(2)
})

it('does not count a read that was under way when the row left', async () => {
  const key = liveItemKey(bot, 'under-way')
  showRow('under-way')()
  showRow('under-way')
  await settle((read) => read.land(waitingOn('e4')))
  expect(isLiveItemFresh(key)).toBe(false)
  await settle((read) => read.land(waitingOn('e6')))
  expect(isLiveItemFresh(key)).toBe(true)
})

it('takes no answer from the notice of a change until the read after it, not one it overtook', async () => {
  const named = { kinds: ['items' as const], itemUids: { 'bot-1': ['overtaken'] } }
  const key = liveItemKey(bot, 'overtaken')
  const leave = showRow('overtaken')
  emitBotsChangedWindowEvent('local', named)
  await settle((read) => read.land(waitingOn('e4')))
  expect(isLiveItemFresh(key)).toBe(false)
  await settle((read) => read.land(waitingOn('e6')))
  expect(isLiveItemFresh(key)).toBe(true)
  emitBotsChangedWindowEvent('local', named)
  expect(isLiveItemFresh(key)).toBe(false)
  await settle((read) => read.land(waitingOn('e8')))
  expect(isLiveItemFresh(key)).toBe(true)
  leave()

  // A notice that names no item, such as after a reconnect, during the reread of a row shown again.
  showRow('overtaken')
  emitBotsChangedWindowEvent('local', { kinds: ['items'] })
  await settle((read) => read.land(waitingOn('e8')))
  expect(isLiveItemFresh(key)).toBe(false)
  await settle((read) => read.land(waitingOn('e10')))
  expect(isLiveItemFresh(key)).toBe(true)
})

it('takes no answer between a refusal and the read it causes', async () => {
  const key = liveItemKey(bot, 'refused')
  showRow('refused')
  await settle((read) => read.land(waitingOn('e4')))
  rereadLiveItem(bot, 'refused')
  expect(isLiveItemFresh(key)).toBe(false)
  await settle((read) => read.land(waitingOn('e6')))
  expect(isLiveItemFresh(key)).toBe(true)
})

it('says a read failed until one lands, also after a reread asked for from the row', async () => {
  const named = { kinds: ['items' as const], itemUids: { 'bot-1': ['failed'] } }
  const key = liveItemKey(bot, 'failed')
  const row = vi.fn()
  showRow('failed', row)
  await settle((read) => read.land(waitingOn('e4')))
  emitBotsChangedWindowEvent('local', named)
  row.mockClear()
  await settle((read) => read.fail())
  expect(hasLiveItemReadFailed(key)).toBe(true)
  // The row was held already, and still has to hear why.
  expect(row).toHaveBeenCalled()

  rereadLiveItem(bot, 'failed')
  await settle((read) => read.fail())
  expect(hasLiveItemReadFailed(key)).toBe(true)
  rereadLiveItem(bot, 'failed')
  await settle((read) => read.land(waitingOn('e4')))
  expect(hasLiveItemReadFailed(key)).toBe(false)
  expect(isLiveItemFresh(key)).toBe(true)
})

it('keeps a taken answer through older reads and the one that shows its ask ended', async () => {
  const key = liveItemKey(bot, 'taken')
  const row = vi.fn()
  showRow('taken', row)
  await settle((read) => read.land(waitingOn('e4')))
  row.mockClear()
  rememberTakenAnswer(bot, 'taken', 'e4', 'CSV')
  expect(row).toHaveBeenCalledTimes(1)

  rereadLiveItem(bot, 'taken')
  await settle((read) => read.land(waitingOn('e4', 'e5')))
  expect(getTakenAnswer(key, 'e4')).toBe('CSV')
  rereadLiveItem(bot, 'taken')
  await settle((read) => read.land(answered('e6')))
  expect(getTakenAnswer(key, 'e4')).toBe('CSV')

  // A reply that lands after the read that shows its ask ended still names the answer.
  rememberTakenAnswer(bot, 'taken', 'e6', 'JSON')
  expect(getTakenAnswer(key, 'e6')).toBe('JSON')
  // One for an item no chat row has read leaves nothing.
  rememberTakenAnswer(bot, 'unread', 'e4', 'CSV')
  expect(getTakenAnswer(liveItemKey(bot, 'unread'), 'e4')).toBeNull()
})
