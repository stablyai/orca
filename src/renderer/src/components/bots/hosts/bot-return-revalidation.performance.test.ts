// @vitest-environment happy-dom
// Guards #87631: returning to a visible remote bot items panel after >=30s revalidates
// at most once per eligible return for the visible panel only (0 calls for hidden/other bots, 0
// calls within 30s, 0 idle polling wakeups, passive returns, and 0 lingering listeners).
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { useBotNeedsYouItems } from '@/components/activity/inbox/use-bot-needs-you-items'
import * as transport from '@/runtime/rpc/calls/runtime-rpc-environment-call'
import {
  provideFocusedHostEnvironmentId,
  isRelayedHostCatchUpRead
} from '@/runtime/rpc/calls/runtime-rpc-background-read'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotChangeKind } from '../../../../../shared/bots/core/bot-change-scope'
import type * as BotHosts from '@/lib/bot-hosts'
import { botTarget } from '@/lib/bot-hosts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { readMoreBotItems, useBotChatItems, useBotItems } from '../items/list/use-bot-items'

type RpcHandler = (
  bot: { hostId: string; id: string },
  method: string,
  params: { chatId?: string; closedCursor?: string; uids?: string[] },
  options?: { background?: boolean }
) => Promise<unknown>

let rpcHandler: RpcHandler = async () => ({ items: [], counts: {} })
let resumeListenerCount = 0
let activeResumeCallbacks = new Set<() => void>()

vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc: (...args: Parameters<RpcHandler>) => rpcHandler(...args)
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
  const originalActivation = Object.getOwnPropertyDescriptor(navigator, 'userActivation')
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
    if (originalActivation) {
      Object.defineProperty(navigator, 'userActivation', originalActivation)
    } else {
      Reflect.deleteProperty(navigator, 'userActivation')
    }
    provideFocusedHostEnvironmentId(() => null)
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

  it('keeps a hidden notice for b through a queued partial read of a', async () => {
    const bot = makeBot('partial', LOCAL_EXECUTION_HOST_ID)
    const reads: string[] = []
    rpcHandler = async (_, _method, { uids }) => {
      reads.push(uids?.join() ?? 'whole')
      return { items: [], counts: {} }
    }
    const notice = (uid: string) =>
      act(() =>
        emitBotsChangedWindowEvent(bot.hostId, {
          botIds: [bot.id],
          kinds: ['items'],
          itemUids: { [bot.id]: [uid] }
        })
      )
    renderHook(() => useBotItems(bot))
    await settle()
    notice('a')
    setVisibility('hidden')
    notice('b')
    await advance(500)
    expect(reads).toEqual(['whole', 'a'])
    setVisibility('visible')
    act(() => fireReturn('visibility'))
    await advance(500)
    expect(reads).toEqual(['whole', 'a', 'whole'])
  })

  it('never retries failed inbox readers or offline panels on focus', async () => {
    const io = countIo()
    const offline = 'runtime:offline'
    setBotHostListing({
      hosts: [
        { hostId: remoteHostId, state: 'live' },
        { hostId: offline, state: 'offline' }
      ],
      updateNeeded: []
    })
    let fail = false
    rpcHandler = io.wrap('rpc', async () => {
      if (fail) {
        throw new Error('failed refresh')
      }
      return { items: [], counts: {} }
    })
    try {
      await expectIoAtScale(
        async (size) => {
          fail = false
          const views = Array.from({ length: size }, (_, i) => {
            const bot = makeBot(`inbox-${size}-${i}`, remoteHostId)
            return renderHook(() => useBotNeedsYouItems(bot, false))
          })
          const bot = makeBot('offline', offline)
          const panel = renderHook(() => useBotItems(bot))
          const filtered = renderHook(() => useBotChatItems(bot, ['chat']))
          await advance(500)
          fail = true
          act(() => {
            emitBotsChangedWindowEvent(remoteHostId, { kinds: ['items'] })
            emitBotsChangedWindowEvent(offline, { kinds: ['items'] })
          })
          await settle()
          expect(views.every((view) => view.result.current.refreshFailed)).toBe(true)
          expect(panel.result.current.refreshFailed && filtered.result.current.failed).toBe(true)
        },
        async () => {
          for (let i = 0; i < 5; i++) {
            await advance(1000)
            act(() => fireReturn('focus'))
            await settle()
          }
        },
        { n: 10, ceiling: { fs: 0, rpc: 0, sql: 0 }, io, cleanup: () => cleanup() }
      )
    } finally {
      io.restore()
    }
  })

  async function loadedList(pages: number, hostId: ExecutionHostId, whole = false) {
    const bot = makeBot(`closed-${pages}-${whole}`, hostId)
    const data = { title: 'old', hide: false, seenEventId: 'e0', state: 'working' }
    const calls: string[] = []
    const depth = pages * 50
    const row = (number: number) => ({
      uid: String(number),
      number,
      lastActivityAt: number,
      status: 'done',
      title: number === 2 || (data.hide && number === depth) ? data.title : '',
      links: number === 2 ? [{ kind: 'dispatch', state: data.state }] : []
    })
    rpcHandler = async (_, _method, { chatId, closedCursor, uids }, options) => {
      calls.push(options?.background ? (uids?.join() ?? chatId ?? 'whole') : 'interactive')
      if (data.hide) {
        setVisibility('hidden')
      }
      const start = closedCursor ? Number(closedCursor.split(':')[0]) - 1 : depth
      const end = start - 49
      return {
        items: uids
          ? uids.map((uid) => row(Number(uid)))
          : Array.from({ length: 50 }, (_, i) => row(start - i)),
        counts: { done: depth },
        seenEventId: data.seenEventId,
        nextClosedCursor: !uids && end > 1 ? `${end}:${end}` : undefined
      }
    }
    const view = renderHook(() => {
      const all = useBotItems(bot, undefined, true, whole)
      const scoped = useBotChatItems(bot, whole ? null : ['chat'])
      return whole ? { read: all.read, readMore: () => readMoreBotItems(bot) } : scoped
    })
    await settle()
    await act(async () => {
      for (let i = 1; i < pages; i++) {
        await view.result.current.readMore()
      }
    })
    const read = () => view.result.current.read
    expect(read()?.items).toHaveLength(depth)
    expect(calls.every((call) => call === 'interactive')).toBe(true)
    calls.length = 0
    return { data, calls, read, bot, view }
  }

  it.each([false, true])(
    'checks only the selected list across five returns, advancing seen mark = %s',
    async (move) => {
      const io = countIo()
      try {
        await expectIoAtScale(
          async (size) => {
            setVisibility('visible')
            const fixture = await loadedList(size, remoteHostId)
            rpcHandler = io.wrap('rpc', rpcHandler)
            return fixture
          },
          async ({ read, calls, data }) => {
            const before = read()
            for (let i = 1; i <= 5; i++) {
              if (move) {
                data.seenEventId = `e${i}`
              }
              await advance(30_000)
              act(() => fireReturn('focus'))
              await settle()
              expect(calls).toHaveLength(i)
              expect(read()?.seenEventId).toBe(data.seenEventId)
              if (!move) {
                expect(read()).toBe(before)
              }
            }
            expect(calls).toEqual(['chat', 'chat', 'chat', 'chat', 'chat'])
          },
          {
            n: 10,
            ceiling: { fs: 0, rpc: 5, sql: 0 },
            io,
            cleanup: async ({ view, data, calls, read }) => {
              const depth = read()?.items.length
              data.title = 'new'
              data.hide = true
              await advance(30_000)
              calls.length = 0
              act(() => fireReturn('resume'))
              await settle()
              expect(calls).toEqual(['chat'])
              expect(read()?.items[0].title).toBe('new')
              expect(read()?.items).toHaveLength(depth!)
              view.unmount()
            }
          }
        )
      } finally {
        io.restore()
      }
    }
  )

  it.each([LOCAL_EXECUTION_HOST_ID, remoteHostId, 'hide-again'] as const)(
    'recovers page three after a hidden notice on %s',
    async (mode) => {
      const whole = mode === 'hide-again'
      const { bot, data, read, calls } = await loadedList(
        3,
        whole ? LOCAL_EXECUTION_HOST_ID : mode,
        whole
      )
      setVisibility('hidden')
      data.title = 'new'
      data.hide = whole
      act(() => emitBotsChangedWindowEvent(bot.hostId, { kinds: ['items'] }))
      await advance(500)
      expect(calls).toEqual([])
      setVisibility('visible')
      act(() => fireReturn('visibility'))
      await advance(500)
      expect(read()?.items.at(-2)?.title).toBe('new')
      expect(calls).not.toContain('interactive')
    }
  )

  it.each([10, 100])('recovers the linked worker on page %i and retains it', async (pages) => {
    const { data, read, calls } = await loadedList(pages, remoteHostId)
    setVisibility('hidden')
    data.state = 'completed'
    act(() => emitBotsChangedWindowEvent(remoteHostId, { kinds: ['workers'], namesItems: true }))
    await advance(500)
    expect(calls).toEqual([])
    setVisibility('visible')
    act(() => fireReturn('visibility'))
    await settle()
    expect(read()?.items.at(-2)?.links[0]).toMatchObject({ state: 'completed' })
    expect(calls).toEqual(expect.arrayContaining(['2', 'whole']))
    calls.length = 0
    const fresh = read()
    await advance(30_000)
    act(() => fireReturn('resume'))
    await settle()
    expect(calls).toEqual(['chat'])
    expect(read()).toBe(fresh)
  })

  it('leaves no catch-up tags when cycling through direct hosts', async () => {
    rpcHandler = async () => ({ items: [], counts: {} })
    for (const size of [10, 100]) {
      const hosts = Array.from({ length: size }, (_, i) => `direct-${size}-${i}`)
      setBotHostListing({
        hosts: hosts.map((id) => ({ hostId: `runtime:${id}` as const, state: 'live' })),
        updateNeeded: []
      })
      for (const id of hosts) {
        const bot = makeBot(id, `runtime:${id}`)
        const view = renderHook(() => useBotItems(bot))
        await advance(30_000)
        act(() => fireReturn('focus'))
        await settle()
        expect(isRelayedHostCatchUpRead(id, 'bots.items.owner.list')).toBe(false)
        view.unmount()
      }
    }
  })

  it('keeps a stopped relay passive during same-host activation but lets Retry wake it', async () => {
    const id = 'relayed-wsl:win:wsl%3Aubuntu'
    const bot = makeBot('relay', toRuntimeExecutionHostId(id))
    setBotHostListing({ hosts: [{ hostId: bot.hostId, state: 'live' }], updateNeeded: [] })
    const requests: unknown[] = []
    let stopped = false
    vi.spyOn(transport, 'callRuntimeEnvironmentWithRevision').mockImplementation(
      async ({ background, wake }) => {
        requests.push({ background, wake })
        if (stopped && !wake) {
          throw new Error('idle')
        }
        return { ok: true, result: { items: [], counts: {} } }
      }
    )
    rpcHandler = (_, _method, params, options) =>
      callRuntimeRpc(botTarget(bot), 'bots.items.owner.list', params, {
        ...options,
        skipCompatibilityCheck: true
      })
    const view = renderHook(() => useBotItems(bot))
    await advance(30_000)
    expect(requests).toHaveLength(1)
    requests.length = 0
    stopped = true
    provideFocusedHostEnvironmentId(() => id)
    Object.defineProperty(navigator, 'userActivation', {
      configurable: true,
      value: { isActive: true }
    })
    act(() => fireReturn('focus'))
    await settle()
    expect(requests).toEqual([{ background: true, wake: false }])
    expect(view.result.current.refreshFailed).toBe(true)
    act(() => view.result.current.retry())
    await advance(500)
    expect(requests[1]).toEqual({ background: false, wake: true })
    expect(view.result.current.refreshFailed).toBe(false)
  })
})
