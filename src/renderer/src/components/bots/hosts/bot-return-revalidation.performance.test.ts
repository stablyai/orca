// @vitest-environment happy-dom
// Guards #87631: bound passive return reads and pause hidden history without losing changes.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { useBotNeedsYouItems } from './use-bot-needs-you-items'
import * as transport from '@/runtime/rpc/calls/runtime-rpc-environment-call'
import * as background from '@/runtime/rpc/calls/runtime-rpc-background-read'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { makeBot as fixtureBot } from '@/components/automations/automations-page-fixtures'
import type { Bot } from '#shared/bot-types'
import type { BotChangeKind } from '#shared/bots/core/bot-change-scope'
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
const activeResumeCallbacks = new Set<() => void>()

vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc: (...args: Parameters<RpcHandler>) => rpcHandler(...args)
}))

function trackIo() {
  const io = countIo()
  onTestFinished(io.restore)
  return io
}

const makeBot = (id: string, hostId: ExecutionHostId) =>
  stampBotHost(hostId, fixtureBot({ id, name: id }))
const setVisibility = (value: 'visible' | 'hidden') =>
  Object.defineProperty(document, 'visibilityState', { configurable: true, value })
const settle = () => act(async () => {})
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

async function returnToPanel(kind: 'focus' | 'visibility' | 'resume' | 'show', ms = 0) {
  await act(async () => {
    if (ms) {
      await vi.advanceTimersByTimeAsync(ms)
    }
    if (kind === 'resume') {
      return activeResumeCallbacks.forEach((callback) => callback())
    }
    if (kind === 'show') {
      setVisibility('visible')
    }
    const focus = kind === 'focus'
    const target = focus ? window : document
    target.dispatchEvent(new Event(focus ? 'focus' : 'visibilitychange'))
  })
}

function setHosts(ids: ExecutionHostId[], offline?: ExecutionHostId) {
  const hosts = ids.map(
    (hostId) => ({ hostId, state: hostId === offline ? 'offline' : 'live' }) as const
  )
  setBotHostListing({ hosts, updateNeeded: [] }, undefined, true)
}

describe('bot return revalidation perf contract', () => {
  const remoteHostId = 'runtime:env-perf-return'

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
    })
    vi.setSystemTime(1_000_000)
    setVisibility('visible')
    activeResumeCallbacks.clear()
    const onSystemResumed = (cb: () => void) => {
      activeResumeCallbacks.add(cb)
      return () => activeResumeCallbacks.delete(cb)
    }
    vi.stubGlobal('api', { ui: { onSystemResumed } })
    setHosts([LOCAL_EXECUTION_HOST_ID, remoteHostId])
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    background.provideFocusedHostEnvironmentId(() => null)
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('bounds 20 focus changes over 10 minutes at N=10 and 10N=100 to <=1 call per eligible return for the visible panel only', async () => {
    const io = trackIo()
    const calledBots: string[] = []
    rpcHandler = io.wrap('rpc', async (bot) => {
      calledBots.push(bot.id)
      return { items: [], counts: {} }
    })
    const docAdd = vi.spyOn(document, 'addEventListener')
    const docRemove = vi.spyOn(document, 'removeEventListener')
    const winAdd = vi.spyOn(window, 'addEventListener')
    const winRemove = vi.spyOn(window, 'removeEventListener')
    await expectIoAtScale(
      async (size) => {
        const bots = Array.from({ length: size }, (_, i) => makeBot(`${size}-${i}`, remoteHostId))
        const views = bots.map((bot) => renderHook(() => useBotItems(bot)))
        await settle()
        views.slice(1).forEach((view) => view.unmount())
        await settle()
        calledBots.length = 0
        return bots[0]
      },
      async (visibleBot) => {
        for (const kind of ['focus', 'visibility', 'resume', 'focus', 'resume'] as const) {
          await returnToPanel(kind, 99_000)
          await returnToPanel('focus', 1000)
          await returnToPanel('visibility', 5000)
          await returnToPanel('resume', 15000)
        }
        setVisibility('hidden')
        await returnToPanel('focus', 60_000)
        await returnToPanel('resume')
        setVisibility('visible')
        await advance(600_000)
        expect(calledBots).toEqual(Array(5).fill(visibleBot.id))
      },
      { n: 10, ceiling: { fs: 0, rpc: 5, sql: 0 }, io, cleanup: () => cleanup() }
    )
    expect(activeResumeCallbacks.size).toBe(0)
    const count = (spy: { mock: { calls: unknown[][] } }, event: string) =>
      spy.mock.calls.filter(([type]) => type === event).length
    expect(count(docAdd, 'visibilitychange')).toBe(count(docRemove, 'visibilitychange'))
    expect(count(winAdd, 'focus')).toBe(count(winRemove, 'focus'))
  })

  it('recovers immediately on missed notice after effect re-run while hidden and on refreshFailed', async () => {
    let shouldFail = false
    let calls = 0
    const retry = Promise.withResolvers<void>()
    rpcHandler = async () => {
      calls += 1
      if (shouldFail) {
        throw new Error('transient remote error')
      }
      if (calls === 4) {
        await retry.promise
      }
      return { items: [], counts: {} }
    }
    const bot = makeBot('recover-bot', remoteHostId)
    const initialProps: BotChangeKind[] = ['items', 'workers']
    const { rerender, unmount } = renderHook((kinds) => useBotItems(bot, kinds), { initialProps })
    await settle()
    expect(calls).toBe(1)
    setVisibility('hidden')
    notice(bot)
    rerender(['items'])
    await settle()
    expect(calls).toBe(1)
    await returnToPanel('show', 1_000)
    expect(calls).toBe(2)
    shouldFail = true
    await advance(1_000)
    notice(bot)
    await settle()
    expect(calls).toBe(3)
    shouldFail = false
    await returnToPanel('focus', 2_000)
    expect(calls).toBe(4)
    await returnToPanel('focus')
    retry.resolve()
    await settle()
    expect(calls).toBe(4)
    unmount()
    expect(activeResumeCallbacks.size).toBe(0)
  })
  function notice(bot: Bot, uid?: string) {
    const itemUids = uid ? { [bot.id]: [uid] } : undefined
    act(() =>
      emitBotsChangedWindowEvent(bot.hostId, { botIds: [bot.id], kinds: ['items'], itemUids })
    )
  }
  it('keeps a hidden notice for b through a queued partial read of a', async () => {
    const bot = makeBot('partial', LOCAL_EXECUTION_HOST_ID)
    const reads: string[] = []
    rpcHandler = async (_, _method, { uids }) => {
      reads.push(uids?.join() ?? 'whole')
      return { items: [], counts: {} }
    }
    renderHook(() => useBotItems(bot))
    await settle()
    notice(bot, 'a')
    setVisibility('hidden')
    notice(bot, 'b')
    await advance(500)
    expect(reads).toEqual(['whole', 'a'])
    await returnToPanel('show')
    await advance(500)
    expect(reads).toEqual(['whole', 'a', 'b'])
  })

  it('never retries failed inbox readers or offline panels on focus', async () => {
    const io = trackIo()
    const offline = 'runtime:offline'
    setHosts([remoteHostId, offline], offline)
    let fail = false
    rpcHandler = io.wrap('rpc', async () => {
      if (fail) {
        throw new Error('failed refresh')
      }
      return { items: [], counts: {} }
    })
    await expectIoAtScale(
      async (size) => {
        fail = false
        const views = Array.from({ length: size }, (_, i) =>
          renderHook(() => useBotNeedsYouItems(makeBot(`inbox-${size}-${i}`, remoteHostId), false))
        )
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
          await returnToPanel('focus', 1000)
        }
      },
      { n: 10, ceiling: { fs: 0, rpc: 0, sql: 0 }, io, cleanup: () => cleanup() }
    )
  })

  async function loadedList(pages: number, hostId: ExecutionHostId, whole = false, linked = true) {
    const bot = makeBot(`closed-${pages}-${whole}`, hostId)
    const data = { title: 'old', hide: false, seenEventId: 'e0', state: 'working' }
    const head = { wait: Promise.resolve(), changed: new Set([2]) }
    const calls: string[] = []
    const scopedCalls: string[] = []
    const depth = pages * 50
    const row = (number: number) => ({
      uid: String(number),
      number,
      lastActivityAt: number,
      status: 'done',
      title: head.changed.has(number) || (data.hide && number === depth) ? data.title : '',
      links: linked && number === 2 ? [{ kind: 'dispatch', state: data.state }] : []
    })
    rpcHandler = async (_, _method, { chatId, closedCursor, uids }, options) => {
      const call = options?.background ? (uids?.join() ?? chatId ?? 'whole') : 'interactive'
      calls.push(call)
      if (chatId) {
        scopedCalls.push(call)
      }
      if (!closedCursor && !uids) {
        await head.wait
      }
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
      return whole ? { ...all, readMore: () => readMoreBotItems(bot) } : scoped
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
    calls.length = scopedCalls.length = 0
    return { data, calls, reads: whole ? calls : scopedCalls, read, bot, view, head }
  }
  it.each([
    [LOCAL_EXECUTION_HOST_ID, true],
    [LOCAL_EXECUTION_HOST_ID, false],
    [remoteHostId, true],
    [remoteHostId, false]
  ] as const)(
    'bounds background tries after a failed named read to five on %s, own list = %s',
    async (hostId, whole) => {
      const { bot, reads } = await loadedList(1, hostId, whole)
      const answer = rpcHandler
      rpcHandler = async (...args) => {
        await answer(...args)
        throw new Error('failed refresh')
      }
      notice(bot, '4')
      await advance(500)
      expect(reads).toEqual(['interactive'])
      await advance(600_000)
      expect(reads.slice(1)).toEqual(Array(5).fill(whole ? 'whole' : 'chat'))
    }
  )
  it.each([false, true])(
    'checks only the selected list across five returns, advancing seen mark = %s',
    async (move) => {
      const io = trackIo()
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
            data.seenEventId = move ? `e${i}` : data.seenEventId
            await returnToPanel('focus', 30_000)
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
            calls.length = 0
            await returnToPanel('resume', 30_000)
            expect(calls).toEqual(['chat'])
            expect(read()?.items[0].title).toBe('new')
            expect(read()?.items).toHaveLength(depth!)
            view.unmount()
          }
        }
      )
    }
  )

  it.each([LOCAL_EXECUTION_HOST_ID, remoteHostId, 'hide-again'] as const)(
    'recovers page three after a hidden notice on %s',
    async (mode) => {
      const whole = mode === 'hide-again'
      const host = whole ? LOCAL_EXECUTION_HOST_ID : mode
      const { bot, data, read, calls } = await loadedList(3, host, whole)
      setVisibility('hidden')
      data.title = 'new'
      data.hide = whole
      notice(bot)
      await advance(500)
      expect(calls).toEqual([])
      await returnToPanel('show')
      await advance(500)
      expect(read()?.items.at(-2)?.title).toBe('new')
      expect(calls).not.toContain('interactive')
    }
  )
  for (const hidden of [1000, 60_000]) {
    for (const mode of ['whole', 'chat', 'chat-only', 'whole-fail', 'chat-fail']) {
      it.each([10, 100])(`holds ${mode} pages for ${hidden} ms at %i pages`, async (pages) => {
        const [list, outcome] = mode.split('-')
        const failed = outcome === 'fail'
        const whole = list === 'whole'
        const { bot, data, read, head, reads } = await loadedList(pages, remoteHostId, whole)
        const applied = !outcome
        const held = Promise.withResolvers<void>()
        head.wait = held.promise
        head.changed = new Set([pages * 50, 4, 2])
        data.title = 'new'
        await returnToPanel('focus', 30_000)
        await advance(50)
        if (outcome !== 'only') {
          notice(bot, '4')
        }
        await advance(50)
        setVisibility('hidden')
        head.wait = Promise.resolve()
        held[failed ? 'reject' : 'resolve']()
        await advance(hidden)
        expect(reads.splice(0)).toEqual(applied ? [list, 'interactive'] : [list])
        expect(read()?.items[0].title).toBe(failed ? '' : 'new')
        expect(read()?.items.at(-4)?.title).toBe(applied ? 'new' : '')
        expect(read()?.items.at(-2)?.title).toBe('old')
        await returnToPanel('show')
        expect(reads).toEqual(Array(pages).fill(list))
        expect(read()?.items.at(-2)?.title).toBe('new')
      })
    }
  }

  const workerNotice = () =>
    act(() => emitBotsChangedWindowEvent(remoteHostId, { kinds: ['workers'], namesItems: true }))
  for (const event of ['hide', 'missed', 'item', 'worker']) {
    it.each([10, 100])(`rechecks queued focus after ${event} at %i pages`, async (pages) => {
      const { bot, data, read, calls } = await loadedList(pages, remoteHostId, true)
      await advance(30_000)
      notice(bot, '4')
      await advance(50)
      expect(calls.splice(0)).toHaveLength(1)
      await returnToPanel('focus')
      await advance(50)
      if (event === 'item' || event === 'worker') {
        const notify = event === 'item' ? () => notice(bot, '2') : workerNotice
        notify()
        await advance(400)
        expect(calls).toEqual(['2'])
        return
      }
      setVisibility('hidden')
      await returnToPanel('visibility')
      if (event === 'missed') {
        data.title = 'new'
        notice(bot)
      }
      await advance(60_000)
      expect(calls).toHaveLength(0)
      await returnToPanel('show')
      expect(calls).toEqual(Array(event === 'missed' ? pages : 1).fill('whole'))
      expect(read()?.items.at(-2)?.title).toBe(data.title)
    })
  }
  it('checks only the head on mount and timer but refreshes an unnamed worker change', async () => {
    const { bot, data, calls, read } = await loadedList(3, remoteHostId, true)
    const handedPairedWorkspaces = [{ environmentId: 'env', worktreeId: 'wt' }]
    const view = renderHook(() => useBotItems({ ...bot, handedPairedWorkspaces }))
    for (const ms of [500, 15_000]) {
      await advance(ms)
      expect(calls.splice(0)).toHaveLength(1)
    }
    data.state = 'completed'
    data.seenEventId = 'e1'
    act(() => emitBotsChangedWindowEvent(remoteHostId, { kinds: ['workers'] }))
    expect(view.result.current.pending).toBe(true)
    await advance(500)
    expect(calls).toHaveLength(3)
    expect(read()?.items.at(-2)?.links[0]).toMatchObject({ state: 'completed' })
  })
  for (const mode of ['scoped', 'linked', 'unlinked', 'queued', 'queued-unlinked']) {
    it.each([10, 100])(`recovers hidden workers (${mode}) at %i pages`, async (pages) => {
      const whole = mode !== 'scoped'
      const linked = !mode.endsWith('unlinked')
      const queued = mode.startsWith('queued')
      const { bot, data, read, calls, view } = await loadedList(pages, remoteHostId, whole, linked)
      const recover = async () => {
        if (queued) {
          notice(bot, '4')
        }
        setVisibility('hidden')
        workerNotice()
        await advance(queued ? 100 : 30_000)
        expect(calls).toEqual([])
        await returnToPanel('show')
        await advance(queued ? 400 : 500)
        expect(calls.splice(0)).toEqual(queued ? [linked ? '4,2' : '4'] : linked ? ['2'] : [])
        if ('pending' in view.result.current) {
          expect(view.result.current.pending).toBe(false)
        }
      }
      const before = read()
      data.state = 'completed'
      await recover()
      if (linked) {
        expect(read()?.items.at(-2)?.links[0]).toMatchObject({ state: 'completed' })
      } else {
        expect(read()).toBe(before)
      }
      const fresh = read()
      if (queued) {
        await recover()
      } else {
        await returnToPanel('resume')
        expect(calls).toEqual([whole ? 'whole' : 'chat'])
      }
      expect(read()).toBe(fresh)
    })
  }
  it('leaves no catch-up tags when cycling through direct hosts', async () => {
    rpcHandler = async () => ({ items: [], counts: {} })
    for (const size of [10, 100]) {
      const hosts = Array.from({ length: size }, (_, i) => `direct-${size}-${i}`)
      setHosts(hosts.map(toRuntimeExecutionHostId))
      for (const id of hosts) {
        const bot = makeBot(id, `runtime:${id}`)
        const view = renderHook(() => useBotItems(bot))
        await returnToPanel('focus', 30_000)
        expect(background.isRelayedHostCatchUpRead(id, 'bots.items.owner.list')).toBe(false)
        view.unmount()
      }
    }
  })
  it('keeps a stopped relay passive during same-host activation but lets Retry wake it', async () => {
    const id = 'relayed-wsl:win:wsl%3Aubuntu'
    const bot = makeBot('relay', toRuntimeExecutionHostId(id))
    setHosts([bot.hostId])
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
      callRuntimeRpc<unknown>(botTarget(bot), 'bots.items.owner.list', params, {
        ...options,
        skipCompatibilityCheck: true
      })
    const view = renderHook(() => useBotItems(bot))
    await advance(30_000)
    expect(requests).toHaveLength(1)
    requests.length = 0
    stopped = true
    background.provideFocusedHostEnvironmentId(() => id)
    vi.stubGlobal('navigator', { userActivation: { isActive: true } })
    await returnToPanel('focus')
    expect(requests).toEqual([{ background: true, wake: false }])
    expect(view.result.current.refreshFailed).toBe(true)
    act(() => view.result.current.retry())
    await advance(500)
    expect(requests[1]).toEqual({ background: false, wake: true })
    expect(view.result.current.refreshFailed).toBe(false)
  })
  it('revalidates default and filtered lists after a backward clock jump', async () => {
    for (const whole of [true, false]) {
      const { calls, view } = await loadedList(1, remoteHostId, whole)
      vi.setSystemTime(Date.now() - 1)
      await returnToPanel(whole ? 'focus' : 'resume')
      await advance(600)
      expect(calls).toEqual([whole ? 'whole' : 'chat'])
      view.unmount()
    }
  })
})
