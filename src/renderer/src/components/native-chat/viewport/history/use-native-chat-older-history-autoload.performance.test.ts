// @vitest-environment happy-dom
// Perf contract: a chat returned to reads no older page before its newest rows arrive (#70494).
import { act, cleanup, renderHook } from '@testing-library/react'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionHistoryPage,
  AgentSessionSubscribeEvent
} from '#shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { countIo, expectIoAtScale, wrapIo } from '#shared/testing/operation-count.test-support'
import { getStructuredAgentSessionReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner'
import { resetStructuredAgentSessionReadOwnersForTests } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-registry'
import type { AppState } from '@/store/types'
import {
  useNativeChatHistoryJump,
  type NativeChatHistoryJumpTarget
} from '../navigation/use-native-chat-history-jump'
import { nativeChatCatchUp } from './native-chat-catch-up'
import { useNativeChatHistoryRetention } from './use-native-chat-history-retention'
import {
  handleNativeChatOlderHistoryGesture,
  useNativeChatOlderHistoryAutoload
} from './use-native-chat-older-history-autoload'
import { useNativeChatReaderScrollInput } from '../scroll/native-chat-reader-scroll-input'
import { useNativeChatTranscriptScroll } from '../scroll/use-native-chat-transcript-scroll'

type BeforeRead = { direction: 'before'; cursor: { sequence: number }; limit: number }
type Deliver = (event: AgentSessionSubscribeEvent) => void
type Fail = (error: Error) => void
type Owner = ReturnType<typeof getStructuredAgentSessionReadOwner>

const host = vi.hoisted(() => ({ history: vi.fn(), subscribe: vi.fn() }))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: async (_target: unknown, method: string, params: unknown) =>
    method === 'agentSession.history' ? readHistory(params) : { ok: true }
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSession: (...args: unknown[]) => subscribe(...args)
}))

const readHistory = wrapIo('rpc', (params: unknown) => host.history(params))
const subscribe = wrapIo('rpc', (...args: unknown[]) => host.subscribe(...args))
const TARGET = { kind: 'local' } as const
const EFFECTS = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: transport start only reads settings from AppState.
  getState: () => ({ settings: {} }) as AppState,
  subscribeRetryNow: () => () => {},
  showsReplyText: true
}

function rows(from: number, to: number): AgentJournalRenderItem[] {
  return Array.from({ length: to - from + 1 }, (_, index) => ({
    itemId: `item-${from + index}`,
    revision: 1,
    sequence: from + index,
    observedAt: from + index,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'row' }] }
  }))
}

function page(
  direction: 'tail' | 'before',
  from: number,
  to: number,
  live: number
): AgentSessionHistoryPage {
  const at = (sequence: number) => ({ epoch: 'epoch-1', sequence })
  return {
    sessionId: 'chat',
    epoch: 'epoch-1',
    fence: 1,
    direction,
    items: rows(from, to),
    removedItemIds: [],
    submissions: [],
    window: { oldest: at(from), newest: at(to), nextCursor: at(direction === 'tail' ? to : from) },
    liveCursor: at(live),
    hasOlder: from > 1,
    hasNewer: to < live
  }
}

const beforePage = ({ cursor, limit }: BeforeRead, live: number) => ({
  ok: true,
  page: page('before', cursor.sequence - limit, cursor.sequence - 1, live)
})

const missedRows = (from: number, to: number, hasNewer?: true): AgentSessionSubscribeEvent => ({
  type: 'batch',
  sessionId: 'chat',
  batch: {
    cursor: { epoch: 'epoch-1', sequence: to },
    items: rows(from, to),
    removedItemIds: [],
    submissions: []
  },
  ...(hasNewer ? { hasNewer } : {})
})

/** The top of the history is in view: a page too short to scroll, or a reader at its top. */
class AlwaysInViewObserver {
  constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {}
  observe(): void {
    this.report([{ isIntersecting: true }])
  }
  disconnect(): void {}
}

const settle = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

/** A chat read to `newest`, showing rows from `oldest`, then hidden with its rows kept. */
async function keptChat(oldest: number, newest: number) {
  const owner = getStructuredAgentSessionReadOwner('chat', TARGET)
  owner.retain()
  owner.publishCreated(page('tail', oldest, newest, newest))
  const leave = owner.activate(EFFECTS)
  stream().deliver(missedRows(newest, newest))
  await settle(0)
  return { owner, leave }
}

function stream(): { deliver: Deliver; fail: Fail } {
  const [, , deliver, fail] = host.subscribe.mock.lastCall!
  return { deliver, fail }
}

/** Older reads wait here until the test answers them. */
function holdOlderReads(live: number): () => void {
  const reads: { read: BeforeRead; resolve: (answer: unknown) => void }[] = []
  host.history.mockImplementation(
    (read: BeforeRead) => new Promise((resolve) => reads.push({ read, resolve }))
  )
  return () => reads.splice(0).forEach(({ read, resolve }) => resolve(beforePage(read, live)))
}

const setBox = <T extends HTMLElement>(el: T, h: number, s: number, t = 0): T =>
  Object.defineProperties(el, {
    clientHeight: { value: h, configurable: true },
    scrollHeight: { value: s, configurable: true },
    scrollTop: { value: t, writable: true, configurable: true }
  })
const SHOWN: { isVisible: boolean; fillsWhileWaiting?: boolean; sourceKey?: string } = {
  isVisible: true
}

/** The transcript's own history hooks over a real read owner. */
function showTranscript(owner: Owner, options?: { manualAtRest?: boolean; sourceKey?: string }) {
  const root = setBox(document.createElement('div'), 900, 900)
  const content = document.createElement('div')
  const sentinel = document.createElement('div')
  const work = { commits: 0 }
  const noop = () => {}
  const no = () => false
  const { result, rerender } = renderHook(
    ({ isVisible, fillsWhileWaiting = false, sourceKey = options?.sourceKey ?? 'chat' }) => {
      const scrollRef = useRef<HTMLDivElement | null>(root)
      const contentRef = useRef<HTMLDivElement | null>(content)
      const { state, ...snapshot } = useSyncExternalStore(owner.subscribe, owner.getSnapshot)
      const catchUp = nativeChatCatchUp({
        readCurrent: snapshot.current,
        readPhase: 'ready',
        catchUpFailed: snapshot.catchUpFailed
      })
      const retention = useNativeChatHistoryRetention({
        root: scrollRef,
        sourceKey,
        isVisible,
        catchUp,
        retainHistory: owner.retainHistory,
        trimHistory: owner.trimHistory,
        initialHistoryAutoLoad: snapshot.initialHistoryAutoLoad
      })
      const scroll = useNativeChatTranscriptScroll({
        scrollRef,
        contentRef,
        itemCount: state.items.length,
        isWorking: false,
        showsTailRow: false,
        isVisible,
        alignToViewportTop: no,
        isAlignPending: no,
        scrollToEnd: noop,
        restoreScrollOffset: noop,
        consumeProgrammaticScroll: no,
        reconcileReaderScroll: noop,
        onLeaveEnd: retention.leaveEnd,
        onScrollUp: retention.pageOlder,
        transcriptKey: sourceKey
      })
      const homeRestManual = Boolean(options?.manualAtRest && !retention.pagingOlder)
      const history = useNativeChatOlderHistoryAutoload({
        scrollRef,
        fillsWhileWaiting,
        historyKey: `${sourceKey}:${snapshot.olderHistoryGeneration}`,
        isVisible,
        hasMore: state.hasOlder,
        autoLoad: retention.autoLoadHistory,
        manualAtRest: homeRestManual,
        catchUp: retention.autoLoadCatchUp,
        onManualLoad: scroll.readerPagesOlder,
        loadingEarlier: snapshot.loadingOlder,
        loadEarlier: owner.loadOlder
      })
      const readerInput = useNativeChatReaderScrollInput(scrollRef, {
        onReaderScroll: (gesture) =>
          handleNativeChatOlderHistoryGesture(
            gesture,
            homeRestManual,
            state.hasOlder,
            scroll.readerPagesOlder,
            retention.askForOlder
          ),
        onLeaveEnd: scroll.readerLeavesEnd,
        onScrollGesture: noop
      })
      const jump = useNativeChatHistoryJump({
        step: () => (state.items.some(({ itemId }) => itemId === JUMP_ROW) ? 'landed' : 'page'),
        sessionKey: sourceKey,
        readCurrent: snapshot.current,
        catchUp,
        oldestSequence: state.items[0]?.sequence,
        isVisible,
        holdHistory: retention.leaveEnd,
        loadEarlier: owner.loadOlder
      })
      const { sentinelRef } = history
      useEffect(() => sentinelRef(sentinel), [sentinelRef])
      useEffect(() => {
        work.commits++
      })
      return { history, jump, retention, readerInput, scroll }
    },
    { initialProps: SHOWN }
  )
  return { result, rerender, work, root }
}

const JUMP_ROW = 'item-100'
const oldestRow = (owner: Owner): number => owner.getSnapshot().state.items[0]!.sequence

describe('older history on return to a chat', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('IntersectionObserver', AlwaysInViewObserver)
    host.history.mockReset()
    host.subscribe.mockReset().mockResolvedValue({ unsubscribe: () => {} })
  })

  afterEach(() => {
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('goes from the kept page to the newest rows in one change, and only then adds older rows', async () => {
    const { owner, leave } = await keptChat(261, 300)
    const answerOlderReads = holdOlderReads(340)
    void owner.loadOlder()
    await settle(0)
    leave()

    const shown = [[261, 300]]
    owner.subscribe(() => {
      const { items } = owner.getSnapshot().state
      const range = [items[0]!.sequence, items.at(-1)!.sequence]
      if (String(range) !== String(shown.at(-1))) {
        shown.push(range)
      }
    })
    showTranscript(owner)
    owner.activate(EFFECTS)
    // Past the one-second cap on holding catch-up frames, which would otherwise hide the order.
    await settle(1500)
    answerOlderReads()
    await settle(1500)
    expect(shown).toEqual([[261, 300]])

    stream().deliver(missedRows(301, 340))
    await settle(100)
    answerOlderReads()
    await settle(100)
    expect(shown).toEqual([
      [261, 300],
      [261, 340],
      [61, 340]
    ])
  })

  it('keeps a reader who left at the top waiting too, until they scroll up again', async () => {
    const { owner, leave } = await keptChat(261, 300)
    const answerOlderReads = holdOlderReads(300)
    const { result, rerender } = showTranscript(owner)
    act(() => result.current.retention.leaveEnd())
    rerender({ isVisible: false })
    leave()
    await settle(0)
    host.history.mockClear()

    rerender({ isVisible: true })
    owner.activate(EFFECTS)
    await settle(5000)
    expect(host.history).not.toHaveBeenCalled()

    act(() => result.current.retention.askForOlder())
    await settle(0)
    answerOlderReads()
    await settle(0)
    expect(oldestRow(owner)).toBe(61)
  })

  it('fills a short page with four reads at most, even when none draws anything, over 300 rows and 10x', async () => {
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          const newest = 2_000 + size
          const { owner, leave } = await keptChat(2_001, newest)
          leave()
          host.history.mockClear()
          const answerOlderReads = holdOlderReads(newest + 1)
          const { result } = showTranscript(owner)
          act(() => result.current.retention.returnToEnd())
          return { owner, answerOlderReads, result }
        },
        async ({ owner, answerOlderReads, result }, size) => {
          owner.activate(EFFECTS)
          stream().deliver(missedRows(2_001 + size, 2_001 + size))
          for (let read = 0; read < 8; read++) {
            await settle(100)
            expect(host.history.mock.calls.length).toBeLessThanOrEqual(read + 1)
            answerOlderReads()
          }
          await settle(5000)
          expect(host.history).toHaveBeenCalledTimes(4)
          expect(result.current.history.isAutoLoadEnabled).toBe(false)
        },
        {
          n: 300,
          io,
          ceiling: { fs: 0, rpc: 5, sql: 0 },
          cleanup: () => {
            cleanup()
            resetStructuredAgentSessionReadOwnersForTests()
          }
        }
      )
    } finally {
      io.restore()
    }
  })

  it('fills a short page while the newest rows are slow, with four reads at most', async () => {
    const { owner, leave } = await keptChat(2_001, 2_300)
    leave()
    const answerOlderReads = holdOlderReads(2_301)
    const { rerender } = showTranscript(owner)
    owner.activate(EFFECTS)
    await settle(400)
    expect(host.history).not.toHaveBeenCalled()
    rerender({ isVisible: true, fillsWhileWaiting: true })
    for (let read = 0; read < 8; read++) {
      await settle(100)
      answerOlderReads()
    }
    await settle(5000)
    expect(host.history).toHaveBeenCalledTimes(4)
    expect(oldestRow(owner)).toBe(1_201)
  })

  it('offers a manual load only once catching up fails, and until it is current', async () => {
    const { owner, leave } = await keptChat(261, 300)
    leave()
    const answerOlderReads = holdOlderReads(300)
    const { result } = showTranscript(owner)
    owner.activate(EFFECTS)
    await settle(5000)
    expect(result.current.history.isAutoLoadEnabled).toBe(true)

    stream().fail(new Error('socket closed'))
    await settle(0)
    expect(result.current.history.isAutoLoadEnabled).toBe(false)
    act(() => result.current.history.loadEarlierManually())
    await settle(0)
    answerOlderReads()
    await settle(0)
    expect(oldestRow(owner)).toBe(61)

    await settle(1000)
    stream().deliver(missedRows(301, 340))
    await settle(100)
    expect(result.current.history.isAutoLoadEnabled).toBe(true)
  })

  const returning = [
    { kind: 'item', id: JUMP_ROW, budget: { pages: 3 } },
    { kind: 'subagent', agentId: 'agent' }
  ] as const satisfies readonly NativeChatHistoryJumpTarget[]
  const jumpOnReturn = async (target: NativeChatHistoryJumpTarget) => {
    // With the older page, more rows than a chat keeps unless its history is held.
    const { owner, leave } = await keptChat(201, 1_200)
    leave()
    const answerOlderReads = holdOlderReads(1_205)
    const { result } = showTranscript(owner)
    owner.activate(EFFECTS)
    const settled = vi.fn()
    act(() => result.current.jump.start(target, settled))
    await settle(5000)
    return { owner, answerOlderReads, settled }
  }

  it.each(returning)(
    'reads history for a returning $kind after the newest rows, and keeps what it read',
    async (target) => {
      const { owner, answerOlderReads, settled } = await jumpOnReturn(target)
      expect(host.history).not.toHaveBeenCalled()

      stream().deliver(missedRows(1_201, 1_205))
      await settle(100)
      answerOlderReads()
      await settle(0)
      expect(settled).toHaveBeenLastCalledWith('landed')
      act(() => owner.trimHistory())
      expect(oldestRow(owner)).toBe(1)
    }
  )

  it.each(returning)('lands a waiting $kind as soon as its row loads', async (target) => {
    const { owner, answerOlderReads, settled } = await jumpOnReturn(target)
    void owner.loadOlder()
    await settle(0)
    answerOlderReads()
    await settle(0)
    expect(settled).toHaveBeenLastCalledWith('landed')
    expect(owner.getSnapshot().current).toBe(false)
  })

  it.each(returning)('releases a waiting $kind when catching up fails', async (target) => {
    const { answerOlderReads, settled } = await jumpOnReturn(target)
    stream().fail(new Error('socket closed'))
    await settle(0)
    answerOlderReads()
    await settle(0)
    expect(settled).toHaveBeenLastCalledWith('landed')
  })

  it.each([300, 3_000])(
    'sends only its subscribe while catching up over %i rows and 10x',
    async (n) => {
      const io = countIo()
      try {
        await expectIoAtScale(
          async (size) => {
            const { owner, leave } = await keptChat(1_001, 1_000 + size)
            leave()
            holdOlderReads(0)
            return { owner, work: showTranscript(owner).work }
          },
          async ({ owner, work }, size) => {
            owner.activate(EFFECTS)
            await settle(5000)
            const before = work.commits
            for (let row = 1_001 + size; row <= 1_020 + size; row++) {
              stream().deliver(missedRows(row, row, true))
              await settle(100)
            }
            expect(work.commits - before).toBe(20)
          },
          {
            n,
            io,
            ceiling: { fs: 0, rpc: 1, sql: 0 },
            cleanup: () => {
              cleanup()
              resetStructuredAgentSessionReadOwnersForTests()
            }
          }
        )
      } finally {
        io.restore()
      }
    }
  )

  const openHomeAtRest = async (totalRows: number, settleMs = 200) => {
    const oldest = totalRows - 9
    const { owner, leave } = await keptChat(oldest, totalRows)
    leave()
    host.history.mockClear()
    const answerOlderReads = holdOlderReads(totalRows + 1)
    const view = showTranscript(owner, { manualAtRest: true })
    owner.activate(EFFECTS)
    stream().deliver(missedRows(totalRows + 1, totalRows + 1))
    await settle(settleMs)
    const [content, nested, child] = ['div', 'div', 'span'].map((t) => document.createElement(t))
    nested!.style.overflowY = 'auto'
    setBox(nested!, 100, 400, 40).appendChild(child!)
    view.root.append(content!, nested!)
    document.body.appendChild(view.root)
    const dispose = () => {
      view.root.remove()
      cleanup()
      resetStructuredAgentSessionReadOwnersForTests()
    }
    return { owner, oldest, answerOlderReads, content: content!, child: child!, dispose, ...view }
  }

  it('latches automatic before reads off at rest and across disclosure readerLeavesEnd on Home across 300/3k/30k rows, while genuine upward intent and manual load still page', async () => {
    for (const totalRows of [300, 3_000, 30_000]) {
      const h = await openHomeAtRest(totalRows, 2000)
      const st = () => {
        const { retention: r, history: y } = h.result.current
        return [r.browsing, r.pagingOlder, y.isAutoLoadEnabled]
      }
      expect([host.history.mock.calls.length, ...st()]).toEqual([0, false, false, false])
      act(() => h.result.current.scroll.readerLeavesEnd())
      await settle(0)
      expect([host.history.mock.calls.length, ...st()]).toEqual([0, true, false, false])
      act(() => h.result.current.history.loadEarlierManually())
      await settle(0)
      expect([host.history.mock.calls.length, ...st()]).toEqual([1, true, true, true])
      h.answerOlderReads()
      await settle(0)
      expect(oldestRow(h.owner)).toBeLessThan(h.oldest)
      act(() => h.result.current.scroll.readerLeavesEnd())
      expect(st()).toEqual([true, true, true])
      h.rerender({ isVisible: true, sourceKey: 'other-chat' })
      expect(st()).toEqual([false, false, false])
      h.dispose()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes minimal synthetic React event fields read by nativeChatReaderScrollInputHandlers.
    const ev = <T>(e: unknown) => e as T
    type Home = Awaited<ReturnType<typeof openHomeAtRest>>
    const sp = (c: Home) => c.result.current.readerInput.scrollerProps
    const touch = (c: Home, target: EventTarget, y?: number) => {
      const touches = y === undefined ? [] : [{ clientY: y }]
      return ev<React.TouchEvent<HTMLDivElement>>({ target, currentTarget: c.root, touches })
    }
    const drag = (c: Home, t: EventTarget, y0: number, y1: number) => {
      sp(c).onTouchStart?.(touch(c, t, y0))
      sp(c).onTouchMove?.(touch(c, t, y1))
      sp(c).onTouchEnd?.(touch(c, t))
    }
    const c1 = await openHomeAtRest(300)
    act(() => {
      c1.result.current.scroll.readerLeavesEnd()
      sp(c1).onPointerDown?.(ev({ target: c1.root, currentTarget: c1.root }))
      sp(c1).onTouchMove?.(touch(c1, c1.content, 200))
      drag(c1, c1.content, 240, 200)
      drag(c1, c1.child, 200, 250)
    })
    await settle(100)
    const r1 = c1.result.current.retention
    expect([host.history.mock.calls.length, r1.browsing, r1.pagingOlder]).toEqual([0, true, false])
    act(() => drag(c1, c1.content, 200, 250))
    await settle(0)
    expect(host.history).toHaveBeenCalledTimes(1)
    c1.dispose()

    const fireAll: ((c: Home) => void)[] = [
      (c) => sp(c).onWheel?.(ev({ target: c.content, currentTarget: c.root, deltaY: -40 })),
      (c) =>
        sp(c).onKeyDown?.(
          ev({ target: c.content, currentTarget: c.root, key: 'ArrowUp', nativeEvent: {} })
        ),
      (c) => {
        const s = ev<React.UIEvent<HTMLDivElement>>({ nativeEvent: new Event('scroll') })
        setBox(c.root, 900, 1200, 300)
        c.result.current.scroll.onScroll(s)
        c.root.scrollTop = 100
        c.result.current.scroll.onScroll(s)
      }
    ]
    for (const fire of fireAll) {
      const c = await openHomeAtRest(300)
      act(() => c.result.current.scroll.readerLeavesEnd())
      await settle(0)
      expect(host.history).not.toHaveBeenCalled()
      act(() => fire(c))
      await settle(0)
      expect(host.history).toHaveBeenCalledTimes(1)
      c.dispose()
    }
  })
})
