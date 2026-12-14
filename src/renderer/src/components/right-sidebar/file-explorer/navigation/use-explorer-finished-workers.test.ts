// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../../shared/bot-types'
import type {
  BotChatTreeChat,
  BotChatTreeWorker
} from '../../../../../../shared/bots/bot-chat-tree'
import { useExplorerFinishedWorkers } from './use-explorer-finished-workers'

const callBotRpc = vi.fn()
vi.mock('@/lib/bot-hosts', () => ({
  callBotRpc: (...args: unknown[]) => callBotRpc(...args)
}))

const bot = { id: 'bot-1', hostId: 'local', folderWorkspaceId: 'fw-1' } as unknown as Bot

function worker(key: string, overrides: Partial<BotChatTreeWorker> = {}): BotChatTreeWorker {
  return { title: key, state: 'done', startedAt: 1, key, ...overrides }
}

function chat(key: string, finished: BotChatTreeWorker[], total: number): BotChatTreeChat {
  return {
    chatId: key,
    title: `Chat ${key}`,
    origin: 'home',
    live: 'idle',
    lastActiveAt: 0,
    unread: false,
    closed: false,
    running: [],
    runningTotal: 0,
    finished,
    finishedTotal: total,
    failedTotal: 0
  }
}

function rpcReturning(pages: Record<string, BotChatTreeWorker[]>): void {
  callBotRpc.mockImplementation(async (_ref: unknown, _method: unknown, params: unknown) => {
    const ask = params as { chatId: string; finishedAfter?: { key: string } }
    const all = pages[ask.chatId] ?? []
    const start = ask.finishedAfter
      ? all.findIndex((entry) => entry.key === ask.finishedAfter?.key) + 1
      : 0
    return {
      chats: [
        { ...chat(ask.chatId, all.slice(start, start + 2), all.length), finishedTotal: all.length }
      ]
    }
  })
}

afterEach(() => {
  callBotRpc.mockReset()
})

async function settle(times = 10): Promise<void> {
  for (let round = 0; round < times; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

describe('useExplorerFinishedWorkers', () => {
  it('pages past the shown workers until the chat total is covered', async () => {
    const all = [
      worker('shown-1'),
      worker('shown-2'),
      worker('page2'),
      worker('page3'),
      worker('page4')
    ]
    rpcReturning({ c1: all })
    const { result } = renderHook(() =>
      useExplorerFinishedWorkers(bot, [chat('c1', [all[0], all[1]], all.length)])
    )
    await settle()
    expect(result.current.get('c1')?.map((entry) => entry.key)).toEqual(['page2', 'page3', 'page4'])
    expect(callBotRpc.mock.calls.length).toBeGreaterThan(0)
  })

  it('does not page a chat whose shown page already covers the total', async () => {
    rpcReturning({})
    const { result } = renderHook(() =>
      useExplorerFinishedWorkers(bot, [chat('c1', [worker('only')], 1)])
    )
    await settle()
    expect(result.current.size).toBe(0)
    expect(callBotRpc).not.toHaveBeenCalled()
  })

  it('stays quiet without a bot to read', async () => {
    rpcReturning({})
    const { result } = renderHook(() =>
      useExplorerFinishedWorkers(null, [chat('c1', [worker('shown-1'), worker('shown-2')], 4)])
    )
    await settle()
    expect(result.current.size).toBe(0)
    expect(callBotRpc).not.toHaveBeenCalled()
  })

  it('stops at the page cap instead of looping forever on a lying total', async () => {
    let round = 0
    callBotRpc.mockImplementation(async (_ref: unknown, _method: unknown, params: unknown) => {
      const ask = params as { chatId: string; finishedAfter?: { key: string } }
      round += 1
      const page = [worker(`p${round}-a`), worker(`p${round}-b`), worker(`p${round}-c`)]
      void ask
      return { chats: [{ ...chat(ask.chatId, page, 9999), finishedTotal: 9999 }] }
    })
    const { result } = renderHook(() =>
      useExplorerFinishedWorkers(bot, [chat('c1', [worker('shown-1'), worker('shown-2')], 9999)])
    )
    await settle(6)
    const got = result.current.get('c1') ?? []
    expect(got.length).toBeGreaterThan(0)
    expect(got.length).toBeLessThanOrEqual(32 * 3)
    expect(round).toBeLessThanOrEqual(32)
  })

  it('merges pages for several chats independently', async () => {
    const allA = [worker('a1'), worker('a2'), worker('a3')]
    const allB = [worker('b1'), worker('b2'), worker('b3')]
    rpcReturning({ ca: allA, cb: allB })
    const { result } = renderHook(() =>
      useExplorerFinishedWorkers(bot, [
        chat('ca', [allA[0], allA[1]], allA.length),
        chat('cb', [allB[0], allB[1]], allB.length)
      ])
    )
    await settle()
    expect(result.current.get('ca')?.map((entry) => entry.key)).toEqual(['a3'])
    expect(result.current.get('cb')?.map((entry) => entry.key)).toEqual(['b3'])
  })

  it('pages a chat that shows a single worker too', async () => {
    const all = [worker('s1'), worker('p2'), worker('p3')]
    rpcReturning({ c1: all })
    const { result } = renderHook(() => useExplorerFinishedWorkers(bot, [chat('c1', [all[0]], 3)]))
    await settle()
    expect(result.current.get('c1')?.map((entry) => entry.key)).toEqual(['p2', 'p3'])
  })

  it('retries a failed shape after the pause instead of never', async () => {
    const all = [worker('s1'), worker('s2'), worker('p2')]
    let failing = true
    callBotRpc.mockImplementation(async () => {
      if (failing) {
        throw new Error('host unavailable')
      }
      return { chats: [{ ...chat('c1', [all[2]], 3), finishedTotal: 3 }] }
    })
    const { result, rerender } = renderHook(
      ({ chats }: { chats: BotChatTreeChat[] }) => useExplorerFinishedWorkers(bot, chats),
      { initialProps: { chats: [chat('c1', [all[0], all[1]], 3)] } }
    )
    await settle()
    expect(result.current.size).toBe(0)
    failing = false
    // The retry pause has passed; the same shape read again goes through.
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000)
    rerender({ chats: [chat('c1', [all[0], all[1]], 3)] })
    await settle()
    nowSpy.mockRestore()
    expect(result.current.get('c1')?.map((entry) => entry.key)).toEqual(['p2'])
  })

  it('keeps pages scoped to the current bot across switches', async () => {
    const allA = [worker('a1'), worker('a2'), worker('a3')]
    const allB = [worker('b1'), worker('b2'), worker('b3')]
    rpcReturning({ ca: allA, cb: allB })
    const botB = { id: 'bot-2', hostId: 'local', folderWorkspaceId: 'fw-2' } as unknown as Bot
    const { result, rerender } = renderHook(
      ({ activeBot, chats }: { activeBot: Bot | null; chats: BotChatTreeChat[] }) =>
        useExplorerFinishedWorkers(activeBot, chats),
      {
        initialProps: {
          activeBot: bot as Bot | null,
          chats: [chat('ca', [allA[0], allA[1]], 3)]
        }
      }
    )
    await settle()
    expect(result.current.get('ca')?.map((entry) => entry.key)).toEqual(['a3'])
    rerender({ activeBot: botB, chats: [chat('cb', [allB[0], allB[1]], 3)] })
    await settle()
    expect(result.current.get('ca')).toBeUndefined()
    expect(result.current.get('cb')?.map((entry) => entry.key)).toEqual(['b3'])
  })

  it('reruns a read cancelled mid-flight for the same shape', async () => {
    const all = [worker('s1'), worker('s2'), worker('p2')]
    let resolvePage: ((value: unknown) => void) | null = null
    callBotRpc.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePage = resolve
        })
    )
    const { result, rerender } = renderHook(
      ({ chats }: { chats: BotChatTreeChat[] }) => useExplorerFinishedWorkers(bot, chats),
      { initialProps: { chats: [chat('c1', [all[0], all[1]], 3)] } }
    )
    await act(async () => {
      await Promise.resolve()
    })
    // An unrelated refresh re-creates the chats array; the in-flight run is cancelled and the
    // replacement run for the same shape must be allowed to start and land.
    rerender({ chats: [chat('c1', [all[0], all[1]], 3)] })
    await act(async () => {
      resolvePage?.({ chats: [{ ...chat('c1', [all[2]], 3), finishedTotal: 3 }] })
      await Promise.resolve()
    })
    await settle()
    expect(result.current.get('c1')?.map((entry) => entry.key)).toEqual(['p2'])
  })

  it('retries a failed shape on its own timer while the bot stays idle', async () => {
    vi.useFakeTimers()
    try {
      const all = [worker('s1'), worker('s2'), worker('p2')]
      let failing = true
      callBotRpc.mockImplementation(async () => {
        if (failing) {
          throw new Error('host unavailable')
        }
        return { chats: [{ ...chat('c1', [all[2]], 3), finishedTotal: 3 }] }
      })
      const { result } = renderHook(() =>
        useExplorerFinishedWorkers(bot, [chat('c1', [all[0], all[1]], 3)])
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(result.current.size).toBe(0)
      failing = false
      // No refresh ever arrives: only the scheduled retry wakes the shape up.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000 + 1)
      })
      expect(result.current.get('c1')?.map((entry) => entry.key)).toEqual(['p2'])
    } finally {
      vi.useRealTimers()
    }
  })
})
