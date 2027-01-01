// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { BotChatTreeRead } from '#shared/bots/chat-tree/bot-chat-tree'
import type { RuntimeRpcCallOptions } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useBotChatTree } from './use-bot-chat-tree'

type RecordedCall = {
  method: string
  botId?: string
  options?: RuntimeRpcCallOptions
}

const rpcCalls: RecordedCall[] = []
let failNextCount = 0
let hostClockOffsetMs = 0
let snoozeUntilHostMs = 6_000
let chatTitleSuffix = ''

const bot = makeTestBot({ id: 'bot-snooze', name: 'Snooze Bot' })
const remoteBot = stampBotHost(
  'runtime:env-1',
  makeTestBot({ id: 'bot-remote', name: 'Remote Bot' })
)
const otherBot = makeTestBot({ id: 'bot-other', name: 'Other Bot' })
const reopenBot = makeTestBot({ id: 'bot-reopen', name: 'Reopen Bot' })
const itemsNoticeBot = stampBotHost(
  'runtime:env-items',
  makeTestBot({ id: 'bot-items-notice', name: 'Items Notice Bot' })
)

function chatTreeFor(botId: string, hostNow: number): BotChatTreeRead {
  const hasItem =
    botId === bot.id ||
    botId === remoteBot.id ||
    botId === reopenBot.id ||
    botId === itemsNoticeBot.id
  const awake = hasItem && hostNow >= snoozeUntilHostMs
  return {
    chats: [
      {
        chatId: `${botId}-chat-1`,
        title: `Task Chat${chatTitleSuffix}`,
        origin: 'side',
        live: 'idle',
        ...(awake ? { itemNeedsYou: true as const } : {}),
        lastActiveAt: 100,
        unread: false,
        closed: false,
        running: [],
        runningTotal: 0,
        finished: [],
        finishedTotal: 0,
        failedTotal: 0
      }
    ],
    workspaceChats: {},
    ...(hasItem && !awake
      ? {
          itemNeedsYouWakeAt: snoozeUntilHostMs,
          itemNeedsYouWakeInMs: Math.max(0, snoozeUntilHostMs - hostNow)
        }
      : {})
  }
}

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    _target: unknown,
    method: string,
    params?: { botId?: string },
    options?: RuntimeRpcCallOptions
  ) => {
    const hostNow = Date.now() + hostClockOffsetMs
    rpcCalls.push({ method, ...(params?.botId ? { botId: params.botId } : {}), options })
    if (method === 'bots.chatTree') {
      if (failNextCount > 0) {
        failNextCount -= 1
        throw new Error('transient host read failure')
      }
      return chatTreeFor(params?.botId ?? '', hostNow)
    }
    throw new Error(`Unexpected RPC: ${method}`)
  }
}))

afterEach(() => {
  cleanup()
  rpcCalls.length = 0
  failNextCount = 0
  hostClockOffsetMs = 0
  snoozeUntilHostMs = 6_000
  chatTitleSuffix = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('uses host-relative itemNeedsYouWakeInMs under remote clock skew and sends background no-wake RPCs', async () => {
  vi.useFakeTimers({ now: 1_000 })
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  // Remote host clock is 5 minutes ahead of the client clock; item wakes in 5s on the host.
  hostClockOffsetMs = 300_000
  snoozeUntilHostMs = 1_000 + hostClockOffsetMs + 5_000

  const watched = renderHook(() => useBotChatTree(remoteBot))
  const untouched = renderHook(() => useBotChatTree(otherBot))
  await act(() => vi.advanceTimersByTimeAsync(0))

  expect(watched.result.current.chats[0]?.itemNeedsYou).toBeUndefined()
  expect(watched.result.current.itemNeedsYouWakeInMs).toBe(5_000)

  rpcCalls.length = 0
  // Before snooze expiry (4.5s < 5s): no premature wake despite 5-minute clock offset.
  await act(() => vi.advanceTimersByTimeAsync(4_500))
  expect(rpcCalls).toEqual([])
  expect(watched.result.current.chats[0]?.itemNeedsYou).toBeUndefined()

  // Past snooze expiry + margin (5.1s >= 5.05s): wakes with explicit background + no-wake options.
  await act(() => vi.advanceTimersByTimeAsync(600))
  expect(watched.result.current.chats[0]?.itemNeedsYou).toBe(true)
  expect(untouched.result.current.chats[0]?.itemNeedsYou).toBeUndefined()
  expect(rpcCalls).toEqual([
    {
      method: 'bots.chatTree',
      botId: remoteBot.id,
      options: { background: true, wake: false }
    }
  ])

  // Once wake clears, no further wake timers fire.
  rpcCalls.length = 0
  await act(() => vi.advanceTimersByTimeAsync(10_000))
  expect(rpcCalls).toEqual([])
})

it('preserves readReceivedAt on the retained object after reuseEqualJson across collapse and reopen', async () => {
  vi.useFakeTimers({ now: 1_000 })
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  snoozeUntilHostMs = 11_000

  // First read at t=1_000 (wakeInMs = 10_000).
  const view = renderHook(() => useBotChatTree(reopenBot))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(view.result.current.itemNeedsYouWakeInMs).toBe(10_000)

  // Second changed read at t=2_000 (reuseEqualJson creates a new root; wakeInMs = 9_000, deadline = 11_000).
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  chatTitleSuffix = ' (updated)'
  emitBotsChangedWindowEvent('local', { botIds: [reopenBot.id], kinds: ['chats'] })
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(view.result.current.chats[0]?.title).toBe('Task Chat (updated)')
  expect(view.result.current.itemNeedsYouWakeInMs).toBe(9_000)

  // Collapse the bot, wait 4s (t=6_000), then reopen while the refresh RPC is blocked (fails once).
  view.unmount()
  await act(() => vi.advanceTimersByTimeAsync(4_000))
  rpcCalls.length = 0
  failNextCount = 1
  vi.spyOn(console, 'error').mockImplementation(() => {})

  const reopened = renderHook(() => useBotChatTree(reopenBot))
  // Kept snapshot is shown immediately; its reopen refresh fails so the kept value stays in place.
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(reopened.result.current.chats[0]?.title).toBe('Task Chat (updated)')
  expect(reopened.result.current.itemNeedsYouWakeInMs).toBe(9_000)

  // Original deadline is t=11_000 (5s from t=6_000, NOT 9s from t=6_000).
  rpcCalls.length = 0
  await act(() => vi.advanceTimersByTimeAsync(5_100))
  expect(reopened.result.current.chats[0]?.itemNeedsYou).toBe(true)
  expect(
    rpcCalls.some((call) => call.options?.background === true && call.options?.wake === false)
  ).toBe(true)
})

it('uses background no-wake RPC for items-only change notices without downgrading foreground notices', async () => {
  vi.useFakeTimers({ now: 1_000 })
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  snoozeUntilHostMs = 60_000

  renderHook(() => useBotChatTree(itemsNoticeBot))
  await act(() => vi.advanceTimersByTimeAsync(0))
  rpcCalls.length = 0

  // Advance past min read gap (1s) and emit an items-only notice -> background + wake: false.
  await act(() => vi.advanceTimersByTimeAsync(1_100))
  emitBotsChangedWindowEvent(itemsNoticeBot.hostId, {
    botIds: [itemsNoticeBot.id],
    kinds: ['items']
  })
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(rpcCalls).toEqual([
    {
      method: 'bots.chatTree',
      botId: itemsNoticeBot.id,
      options: { background: true, wake: false }
    }
  ])

  // Coalescing an items-only notice with a workers notice keeps foreground options.
  rpcCalls.length = 0
  await act(() => vi.advanceTimersByTimeAsync(1_100))
  emitBotsChangedWindowEvent(itemsNoticeBot.hostId, {
    botIds: [itemsNoticeBot.id],
    kinds: ['items']
  })
  emitBotsChangedWindowEvent(itemsNoticeBot.hostId, {
    botIds: [itemsNoticeBot.id],
    kinds: ['workers']
  })
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(rpcCalls).toEqual([
    {
      method: 'bots.chatTree',
      botId: itemsNoticeBot.id,
      options: {}
    }
  ])
})

it('retries with bounded delay when the snooze wake refresh fails, then recovers on success', async () => {
  vi.useFakeTimers({ now: 1_000 })
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  snoozeUntilHostMs = 6_000

  const watched = renderHook(() => useBotChatTree(bot))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(watched.result.current.chats[0]?.itemNeedsYou).toBeUndefined()

  rpcCalls.length = 0
  // Fail the first two wake refreshes (ok: false), then succeed on the third.
  failNextCount = 2

  // First wake fires at t = 6_050 and fails.
  await act(() => vi.advanceTimersByTimeAsync(5_100))
  expect(rpcCalls).toHaveLength(1)
  expect(watched.result.current.chats[0]?.itemNeedsYou).toBeUndefined()

  // First retry fires after 1_000 ms (attempt 1) and fails.
  await act(() => vi.advanceTimersByTimeAsync(1_100))
  expect(rpcCalls).toHaveLength(2)
  expect(watched.result.current.chats[0]?.itemNeedsYou).toBeUndefined()

  // Second retry fires after 2_000 ms (attempt 2) and succeeds.
  await act(() => vi.advanceTimersByTimeAsync(2_100))
  expect(rpcCalls).toHaveLength(3)
  expect(watched.result.current.chats[0]?.itemNeedsYou).toBe(true)
  expect(watched.result.current.itemNeedsYouWakeAt).toBeUndefined()

  // No further retries once recovered.
  rpcCalls.length = 0
  await act(() => vi.advanceTimersByTimeAsync(10_000))
  expect(rpcCalls).toEqual([])
})
