// G6 at the owning layer: Home's Needs you rows keep the order the list opened with while their dots follow the
// bot's read state as it moves, read in Activity or by another device that raises the cursor.
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type * as BotHosts from '@/lib/bot-hosts'
import { publishBots, readBotHostEpoch } from '@/lib/bot-catalog-snapshot'
import { sendBotHostLinkRead } from '@/lib/bot-host-link-read'
import { startBotItemMarkHostSync } from '@/lib/bot-item-mark-host-sync'
import { applyBotItemMarkEdits, resetBotItemMarksForBotForTest } from '@/lib/bot-item-marks-for-bot'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { BotItemActivityMark } from '../../../../../shared/bots/bot-item-activity-marks'
import { groupBotItems } from '../../../../../shared/bots/bot-item-groups'
import { botItemLiveDot } from './bot-item-live-dot'

type BotHostsModule = typeof BotHosts

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bot-hosts', async (original) => ({
  ...(await original<BotHostsModule>()),
  callBotRpc: rpc
}))
vi.mock('@/lib/bot-host-refresh', () => ({ beginBotHostUpdate: () => () => Promise.resolve() }))

let stop: (() => void) | null = null

afterEach(() => {
  stop?.()
  stop = null
  // A list read clears the host's watermark fact, which a later file sharing this worker would otherwise inherit.
  publishBots([], { threadReplies: false, webhooks: undefined })
  resetBotItemMarksForBotForTest()
  rpc.mockReset()
  vi.useRealTimers()
})

const NOW = Date.parse('2026-12-04T12:00:00Z')

function item(uid: string, number: number, at: number): BotItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: grouping and the dot read only these fields.
  return {
    uid,
    number,
    status: 'needs_you',
    othersLastEventId: `e${at}`,
    lastEventId: `e${at}`,
    lastActivityAt: NOW - number * 60_000,
    owner: { botId: 'g6' }
  } as unknown as BotItem
}

function listBot(itemsSeen: number, itemActivityMarks: Record<string, BotItemActivityMark>): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and the dot read only these fields.
  const bot = { id: 'g6', hostId: 'local', itemsSeen, itemActivityMarks } as Bot
  publishBots([bot], {
    threadReplies: false,
    webhooks: undefined,
    itemsWatermark: { value: true, epoch: readBotHostEpoch('local') ?? 0, runtimeId: undefined },
    readSent: sendBotHostLinkRead('local').sent
  })
  return bot
}

it('G6: a Needs you dot clears live while the rows keep their order; a row the cursor covers stays read', async () => {
  vi.useFakeTimers()
  rpc.mockResolvedValue({ marks: { b: { seen: 6 } } })
  // Read up to e4 as the list opened; a (e5), b (e6) and c (e7) are new.
  let bot = listBot(4, {})
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  stop = startBotItemMarkHostSync()
  const items = [item('a', 1, 5), item('c', 3, 7), item('b', 2, 6)]
  const order = () => groupBotItems(items, null, NOW, 'e4').needs_you.map((row) => row.uid)
  const dots = () => {
    const dot = botItemLiveDot(bot, 'e4')
    return items.map((row) => [row.uid, dot?.(row)])
  }
  expect(order()).toEqual(['a', 'b', 'c'])
  expect(dots()).toEqual([
    ['a', true],
    ['c', true],
    ['b', true]
  ])

  // b is read in Activity: its dot clears at once, before the host answers, and no row moves.
  applyBotItemMarkEdits({ 'local\u0000g6\u0000b': { seen: 6 } })
  expect(dots()).toEqual([
    ['a', true],
    ['c', true],
    ['b', false]
  ])
  expect(order()).toEqual(['a', 'b', 'c'])
  await vi.advanceTimersByTimeAsync(100)

  // Another device reads a: the host raises the cursor to e6. b keeps its mark there; a never had one.
  bot = listBot(6, { b: { seen: 6 } })
  expect(dots()).toEqual([
    ['a', false],
    ['c', true],
    ['b', false]
  ])
  expect(order()).toEqual(['a', 'b', 'c'])
})

it('a host that reads every item as its list opens keeps the mark each row opened with', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and the dot read only these fields.
  const bot = { id: 'g6', hostId: 'local', itemsSeen: 4, itemActivityMarks: {} } as Bot
  publishBots([bot], { threadReplies: false, webhooks: undefined })
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  stop = startBotItemMarkHostSync()
  expect(botItemLiveDot(bot, 'e4')).toBeNull()
})
