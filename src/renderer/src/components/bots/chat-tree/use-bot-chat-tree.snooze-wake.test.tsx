// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'
import type { BotChatTreeRead } from '../../../../../shared/bots/chat-tree/bot-chat-tree'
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

const bot = makeTestBot({ id: 'bot-snooze', name: 'Snooze Bot' })
const remoteBot = stampBotHost(
  'runtime:env-1',
  makeTestBot({ id: 'bot-remote', name: 'Remote Bot' })
)
const otherBot = makeTestBot({ id: 'bot-other', name: 'Other Bot' })

function chatTreeFor(botId: string, hostNow: number): BotChatTreeRead {
  const hasItem = botId === bot.id || botId === remoteBot.id
  const awake = hasItem && hostNow >= snoozeUntilHostMs
  return {
    chats: [
      {
        chatId: `${botId}-chat-1`,
        title: 'Task Chat',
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
