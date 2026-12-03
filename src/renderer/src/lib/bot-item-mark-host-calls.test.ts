import { afterEach, expect, it, vi } from 'vitest'
import { BOT_ITEM_ACTIVITY_MARKS_MAX } from '../../../shared/bots/bot-item-activity-marks'
import {
  botItemMarkQueueOf,
  createBotItemMarkPruneRetries,
  createBotItemMarkPruneTries,
  isBotItemMarkPruneUnverified,
  type BotItemMarkQueues
} from './bot-item-mark-host-calls'

const NOW = 1_800_000_000_000

afterEach(() => {
  vi.useRealTimers()
})

it('asks once per list read and mark, and again once an ask is forgotten', () => {
  const tries = createBotItemMarkPruneTries()
  expect(tries.take('k', { seen: 2 }, 1)).toBe(true)
  expect(tries.take('k', { seen: 2 }, 1)).toBe(false)
  expect(tries.take('k', { seen: 3 }, 1)).toBe(true)
  expect(tries.take('k', { seen: 3 }, 2)).toBe(true)
  // The host couldn't check it: the same list read may ask again.
  tries.forget('k')
  expect(tries.take('k', { seen: 3 }, 2)).toBe(true)
})

it('reads an unchecked prune only from a host that says so', () => {
  expect(isBotItemMarkPruneUnverified({ marks: {}, pruneUnverified: true })).toBe(true)
  expect(isBotItemMarkPruneUnverified({ marks: {} })).toBe(false)
  expect(isBotItemMarkPruneUnverified({ pruneUnverified: 'yes' })).toBe(false)
  expect(isBotItemMarkPruneUnverified(undefined)).toBe(false)
})

it("drops an ask's backoff when the host refuses the call, and the oldest past the marks' bound", () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  const retries = createBotItemMarkPruneRetries(createBotItemMarkPruneTries())
  const bot = { id: 'b', hostId: 'local' as const }
  const queues: BotItemMarkQueues = new Map()
  const queueOf = () => botItemMarkQueueOf(queues, 'local', 'b')
  const unchecked = { marks: {}, pruneUnverified: true }
  const held = (uid: string) => {
    queueOf().prune.add(uid)
    const { send } = retries.take(queues, 'local\u0000b', NOW)
    queues.clear()
    return !send?.prune.has(uid)
  }
  retries.answered(bot, { botId: 'b', marks: {}, prune: ['refused'] }, unchecked, queueOf)
  queues.clear()
  expect(held('refused')).toBe(true)
  // A refusal is the host's last word on the ask.
  retries.answered(bot, { botId: 'b', marks: {}, prune: ['refused'] }, null, queueOf)
  expect(held('refused')).toBe(false)

  retries.answered(bot, { botId: 'b', marks: {}, prune: ['oldest'] }, unchecked, queueOf)
  const others = Array.from({ length: BOT_ITEM_ACTIVITY_MARKS_MAX }, (_, index) => `other-${index}`)
  retries.answered(bot, { botId: 'b', marks: {}, prune: others }, unchecked, queueOf)
  queues.clear()
  expect(held('oldest')).toBe(false)
  expect(held('other-0')).toBe(true)
})
