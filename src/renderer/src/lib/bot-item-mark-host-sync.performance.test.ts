// Perf contract (#56948, D4 §9.3): on a host that keeps the read cursor below the oldest unread item, the mark
// store is a display cache. What it evicts at its 2,000 cap, or trims, is never sent; only this window's own edits
// go, one call per bot.
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type * as BotHosts from '@/lib/bot-hosts'
import type { Bot } from '../../../shared/bot-types'
import type { BotItemActivityMark } from '../../../shared/bots/bot-item-activity-marks'
import { publishBots, readBotHostEpoch } from './bot-catalog-snapshot'
import { sendBotHostLinkRead } from './bot-host-link-read'
import { startBotItemMarkHostSync } from './bot-item-mark-host-sync'
import { applyBotItemMarkEdits, resetBotItemMarksForBotForTest } from './bot-item-marks-for-bot'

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

it("evicting or trimming a watermark host's marks in the store sends nothing; an edit sends once", async () => {
  vi.useFakeTimers()
  const bots = ['p-a', 'p-b', 'p-c', 'p-d', 'p-e'].map((id) => {
    const itemActivityMarks: Record<string, BotItemActivityMark> = {}
    for (let n = 1; n <= 500; n += 1) {
      itemActivityMarks[`u${n}`] = { seen: n }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
    return { id, hostId: 'local', itemsSeen: 0, itemActivityMarks } as Bot
  })
  publishBots(bots, {
    threadReplies: false,
    webhooks: undefined,
    itemsWatermark: { value: true, epoch: readBotHostEpoch('local') ?? 0, runtimeId: undefined },
    readSent: sendBotHostLinkRead('local').sent
  })
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  stop = startBotItemMarkHostSync()
  rpc.mockResolvedValue({ marks: {} })

  // Adopting 2,500 marks evicted 500 from the store.
  const store = () => useAppStore.getState().botItemActivityMarks
  expect(Object.keys(store())).toHaveLength(2000)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(rpc).toHaveBeenCalledTimes(0)

  // Trimming the cache below its cap: no deletes reach the host.
  const trim = Object.fromEntries(
    Object.keys(store())
      .slice(0, 600)
      .map((key) => [key, null])
  )
  useAppStore.getState().applyBotItemActivityMarks(trim)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(rpc).toHaveBeenCalledTimes(0)

  // One edit: one call, naming that item alone.
  applyBotItemMarkEdits({ 'local\u0000p-c\u0000u7': { seen: 7, unread: 7 } })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(rpc).toHaveBeenCalledTimes(1)
  expect(rpc.mock.calls[0][2]).toMatchObject({
    botId: 'p-c',
    marks: { u7: { seen: 7, unread: 7 } }
  })
})
