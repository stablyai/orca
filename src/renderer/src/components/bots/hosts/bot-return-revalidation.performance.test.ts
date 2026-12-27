// @vitest-environment happy-dom
// Guards Item 2473 PR 3: returning to a visible remote bot items panel after >=30s revalidates
// at most once per eligible return for the visible panel only (0 calls for hidden/other bots, 0
// calls within 30s, 0 idle polling wakeups, relayed catch-up tagged, and 0 lingering listeners).
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { isRelayedHostCatchUpRead } from '@/runtime/rpc/calls/runtime-rpc-background-read'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotChangeKind } from '../../../../../shared/bots/core/bot-change-scope'
import type * as BotHosts from '@/lib/bot-hosts'
import { useBotChatItems, useBotItems } from '../items/list/use-bot-items'

type RpcHandler = (
  bot: { hostId: string; id: string },
  method: string,
  params: unknown
) => Promise<unknown>

let rpcHandler: RpcHandler = async () => ({ items: [], counts: {} })
let resumeListenerCount = 0
let activeResumeCallbacks = new Set<() => void>()

vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc: (bot: { hostId: string; id: string }, method: string, params: unknown) =>
    rpcHandler(bot, method, params)
}))

function makeBot(id: string, hostId: ExecutionHostId): Bot {
  return stampBotHost(hostId, {
    id,
    hostId: LOCAL_EXECUTION_HOST_ID,
    name: id,
    folder: id,
    folderWorkspaceId: `ws-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1
  })
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state
  })
}

function fireReturn(kind: 'focus' | 'visibility' | 'resume'): void {
  if (kind === 'focus') {
    window.dispatchEvent(new Event('focus'))
  } else if (kind === 'visibility') {
    document.dispatchEvent(new Event('visibilitychange'))
  } else {
    for (const callback of Array.from(activeResumeCallbacks)) {
      callback()
    }
  }
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve()
    }
  })
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
  await settle()
}

describe('bot return revalidation perf contract', () => {
  const envId = 'env-perf-return'
  const remoteHostId = `runtime:${envId}` as const

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
    })
    vi.setSystemTime(1_000_000)
    setVisibility('visible')
    resumeListenerCount = 0
    activeResumeCallbacks = new Set()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        ui: {
          onSystemResumed: (cb: () => void) => {
            resumeListenerCount += 1
            activeResumeCallbacks.add(cb)
            return () => {
              if (activeResumeCallbacks.delete(cb)) {
                resumeListenerCount -= 1
              }
            }
          }
        }
      }
    })
    setBotHostListing(
      {
        hosts: [
          { hostId: 'local', state: 'live' },
          { hostId: remoteHostId, state: 'live' }
        ],
        updateNeeded: []
      },
      () => {},
      true
    )
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('bounds 20 focus changes over 10 minutes at N=10 and 10N=100 to <=1 call per eligible return for the visible panel only', async () => {
    const io = countIo()
    const calledBots: string[] = []
    rpcHandler = io.wrap('rpc', async (bot) => {
      calledBots.push(bot.id)
      return { items: [], counts: {} }
    })

    const docAdd = vi.spyOn(document, 'addEventListener')
    const docRemove = vi.spyOn(document, 'removeEventListener')
    const winAdd = vi.spyOn(window, 'addEventListener')
    const winRemove = vi.spyOn(window, 'removeEventListener')

    try {
      await expectIoAtScale(
        async (size) => {
          const bots = Array.from({ length: size }, (_, i) =>
            makeBot(`scale-${size}-bot-${i}`, remoteHostId)
          )
          // Mount all N panels, settle initial loads, then leave only 1 visible panel mounted.
          const views = bots.map((bot) => renderHook(() => useBotItems(bot)))
          await settle()
          for (const view of views.slice(1)) {
            view.unmount()
          }
          await settle()
          calledBots.length = 0
          return { visibleBot: bots[0], visibleView: views[0] }
        },
        async ({ visibleBot }) => {
          const triggerKinds: ('focus' | 'visibility' | 'resume')[] = [
            'focus',
            'visibility',
            'resume',
            'focus',
            'resume'
          ]
          // 5 eligible >=30s returns + 15 rapid bursts within 30s = 20 focus changes across 10 simulated minutes.
          for (let round = 0; round < 5; round += 1) {
            // Advance 99s so each round spans 120s (5 * 120s = 600s = 10 minutes).
            await advance(99_000)
            act(() => fireReturn(triggerKinds[round]))
            await settle()
            expect(isRelayedHostCatchUpRead(envId, 'bots.items.owner.list', Date.now())).toBe(true)

            // 3 rapid focus/visibility/resume bursts within <30s must fire 0 extra RPCs.
            await advance(1_000)
            act(() => fireReturn('focus'))
            await settle()
            await advance(5_000)
            act(() => fireReturn('visibility'))
            await settle()
            await advance(15_000)
            act(() => fireReturn('resume'))
            await settle()
          }

          // Hidden window returns and 10 idle minutes fire 0 RPCs (0 idle wakeups/s).
          setVisibility('hidden')
          await advance(60_000)
          act(() => {
            fireReturn('focus')
            fireReturn('resume')
          })
          await settle()
          setVisibility('visible')
          await advance(600_000)

          expect(calledBots).toEqual([
            visibleBot.id,
            visibleBot.id,
            visibleBot.id,
            visibleBot.id,
            visibleBot.id
          ])
        },
        {
          n: 10,
          ceiling: { fs: 0, rpc: 5, sql: 0 },
          io,
          cleanup: async ({ visibleView }) => {
            visibleView.unmount()
            await settle()
          }
        }
      )

      // Zero lingering DOM/IPC listeners after all panels unmount.
      expect(resumeListenerCount).toBe(0)
      const visAdds = docAdd.mock.calls.filter(([type]) => type === 'visibilitychange').length
      const visRemoves = docRemove.mock.calls.filter(([type]) => type === 'visibilitychange').length
      const focusAdds = winAdd.mock.calls.filter(([type]) => type === 'focus').length
      const focusRemoves = winRemove.mock.calls.filter(([type]) => type === 'focus').length
      expect(visAdds).toBe(visRemoves)
      expect(focusAdds).toBe(focusRemoves)
    } finally {
      io.restore()
    }
  })

  it('recovers immediately on missed notice after effect re-run while hidden and on refreshFailed', async () => {
    let shouldFail = false
    let calls = 0
    let resolveInFlight: (() => void) | null = null
    rpcHandler = async () => {
      calls += 1
      if (shouldFail) {
        throw new Error('transient remote error')
      }
      if (resolveInFlight) {
        const wait = new Promise<void>((resolve) => {
          resolveInFlight = resolve
        })
        await wait
      }
      return { items: [], counts: {} }
    }

    const bot = makeBot('recover-bot', remoteHostId)
    const initialKinds: readonly BotChangeKind[] = ['items', 'workers']
    const { rerender, unmount } = renderHook(
      ({ kinds }: { kinds?: readonly BotChangeKind[] }) => useBotItems(bot, kinds),
      { initialProps: { kinds: initialKinds } }
    )
    await settle()
    expect(calls).toBe(1)

    // Hide window, deliver botsChanged, and force an effect re-run while still hidden.
    setVisibility('hidden')
    act(() => emitBotsChangedWindowEvent(remoteHostId, { botIds: [bot.id], kinds: ['items'] }))
    rerender({ kinds: ['items'] })
    await settle()
    expect(calls).toBe(1)

    // Becoming visible immediately recovers the missed notice even within 1s (<30s).
    await advance(1_000)
    setVisibility('visible')
    act(() => fireReturn('visibility'))
    await settle()
    expect(calls).toBe(2)

    // Fail the next refresh so refreshFailed becomes true.
    shouldFail = true
    await advance(1_000)
    act(() => emitBotsChangedWindowEvent(remoteHostId, { botIds: [bot.id], kinds: ['items'] }))
    await settle()
    expect(calls).toBe(3)

    // Returning via focus within 2s (<30s) immediately retries the failed refresh once.
    shouldFail = false
    resolveInFlight = () => {}
    await advance(2_000)
    act(() => fireReturn('focus'))
    await settle()
    expect(calls).toBe(4)

    // Back-to-back focus while that recovery read is still in flight adds 0 extra RPCs.
    act(() => fireReturn('focus'))
    await settle()
    const finish = resolveInFlight
    resolveInFlight = null
    finish()
    await settle()
    expect(calls).toBe(4)

    unmount()
    expect(resumeListenerCount).toBe(0)
  })

  it('revalidates filtered useBotChatItems on >=30s return with relayed catch-up and skips within 30s', async () => {
    let calls = 0
    rpcHandler = async () => {
      calls += 1
      return { items: [], counts: {} }
    }

    const bot = { hostId: remoteHostId, id: 'filtered-bot' }
    const { unmount } = renderHook(() => useBotChatItems(bot, ['chat-1'], 'default'))
    await settle()
    expect(calls).toBe(1)

    // Within 30s -> 0 calls.
    await advance(10_000)
    act(() => fireReturn('focus'))
    await settle()
    expect(calls).toBe(1)

    // Past 30s -> 1 call tagged as relayed host catch-up.
    await advance(25_000)
    act(() => fireReturn('focus'))
    await settle()
    expect(calls).toBe(2)
    expect(isRelayedHostCatchUpRead(envId, 'bots.items.owner.list', Date.now())).toBe(true)

    unmount()
    expect(resumeListenerCount).toBe(0)
  })
})
