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

/** The transcript's own history hooks over a real read owner. */
function showTranscript(owner: Owner, options?: { manualAtRest?: boolean; sourceKey?: string }) {
  const root = document.createElement('div')
  Object.defineProperty(root, 'clientHeight', { value: 900, configurable: true })
  Object.defineProperty(root, 'scrollHeight', { value: 900, configurable: true })
  const sentinel = document.createElement('div')
  const work = { commits: 0 }
  const initialProps: { isVisible: boolean; sourceKey?: string } = {
    isVisible: true,
    sourceKey: options?.sourceKey ?? 'chat'
  }
  const { result, rerender } = renderHook(
    ({
      isVisible,
      sourceKey = options?.sourceKey ?? 'chat'
    }: {
      isVisible: boolean
      sourceKey?: string
    }) => {
      const scrollRef = useRef<HTMLElement | null>(root)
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
      const homeRestManual = Boolean(options?.manualAtRest && !retention.browsing)
      const history = useNativeChatOlderHistoryAutoload({
        scrollRef,
        historyKey: `${sourceKey}:${snapshot.olderHistoryGeneration}`,
        isVisible,
        hasMore: state.hasOlder,
        autoLoad: retention.autoLoadHistory,
        manualAtRest: homeRestManual,
        catchUp: retention.autoLoadCatchUp,
        onManualLoad: retention.leaveEnd,
        loadingEarlier: snapshot.loadingOlder,
        loadEarlier: owner.loadOlder
      })
      const readerInput = useNativeChatReaderScrollInput(scrollRef, {
        onReaderScroll: (gesture) =>
          handleNativeChatOlderHistoryGesture(
            gesture,
            homeRestManual,
            state.hasOlder,
            retention.leaveEnd,
            retention.askForOlder
          ),
        onLeaveEnd: retention.leaveEnd,
        onScrollGesture: () => {}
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
      return { history, jump, retention, readerInput }
    },
    { initialProps }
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

  it('latches automatic before reads off at rest on an exposed retained Home page across 300/3k/30k rows, while explicit intent still pages', async () => {
    for (const totalRows of [300, 3_000, 30_000]) {
      const oldest = totalRows - 9
      const { owner, leave } = await keptChat(oldest, totalRows)
      leave()
      host.history.mockClear()
      const answerOlderReads = holdOlderReads(totalRows + 1)
      const { result, rerender } = showTranscript(owner, { manualAtRest: true })
      owner.activate(EFFECTS)
      stream().deliver(missedRows(totalRows + 1, totalRows + 1))
      await settle(2000)

      // Zero automatic before RPCs at rest, manual affordance offered, source-matched browsing is false.
      expect(host.history).not.toHaveBeenCalled()
      expect(result.current.retention.browsing).toBe(false)
      expect(result.current.history.isAutoLoadEnabled).toBe(false)

      // Explicit upward browsing (leaveEnd) releases the rest-latch and pages older history.
      act(() => result.current.retention.leaveEnd())
      await settle(0)
      expect(result.current.retention.browsing).toBe(true)
      expect(result.current.history.isAutoLoadEnabled).toBe(true)
      expect(host.history).toHaveBeenCalledTimes(1)
      answerOlderReads()
      await settle(0)
      expect(oldestRow(owner)).toBeLessThan(oldest)

      // Switching sourceKey resets source-matched browsing back to false.
      rerender({ isVisible: true, sourceKey: 'other-chat' })
      expect(result.current.retention.browsing).toBe(false)
      expect(result.current.history.isAutoLoadEnabled).toBe(false)

      cleanup()
      resetStructuredAgentSessionReadOwnersForTests()
    }
  })

  it('requires real upward transcript intent (not directionless, downward, or nested-scroller touch) to load older history on an exposed Home page', async () => {
    const setupHome = async () => {
      const { owner, leave } = await keptChat(291, 300)
      leave()
      host.history.mockClear()
      holdOlderReads(301)
      const { result, root } = showTranscript(owner, { manualAtRest: true })
      const content = document.createElement('div')
      const nested = document.createElement('div')
      nested.style.overflowY = 'auto'
      Object.defineProperties(nested, {
        clientHeight: { value: 100, configurable: true },
        scrollHeight: { value: 400, configurable: true },
        scrollTop: { value: 40, configurable: true }
      })
      const nestedChild = document.createElement('span')
      nested.appendChild(nestedChild)
      root.append(content, nested)
      document.body.appendChild(root)
      owner.activate(EFFECTS)
      stream().deliver(missedRows(301, 301))
      await settle(200)
      return { root, content, nestedChild, result }
    }
    const asSynthetic = <T>(event: unknown): T =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes minimal synthetic React event fields read by nativeChatReaderScrollInputHandlers.
      event as T
    const touch = (target: EventTarget, currentTarget: HTMLDivElement, clientY?: number) =>
      asSynthetic<React.TouchEvent<HTMLDivElement>>({
        target,
        currentTarget,
        touches: clientY === undefined ? [] : [{ clientY }]
      })

    const c1 = await setupHome()
    const props1 = () => c1.result.current.readerInput.scrollerProps
    const drag = (target: EventTarget, y0: number, y1: number) => {
      props1().onTouchStart?.(touch(target, c1.root, y0))
      props1().onTouchMove?.(touch(target, c1.root, y1))
      props1().onTouchEnd?.(touch(target, c1.root))
    }
    act(() => {
      props1().onTouchMove?.(touch(c1.content, c1.root, 200))
      drag(c1.content, 240, 200)
      drag(c1.nestedChild, 200, 250)
    })
    await settle(100)
    expect(host.history).not.toHaveBeenCalled()
    expect(c1.result.current.retention.browsing).toBe(false)

    act(() => drag(c1.content, 200, 250))
    await settle(0)
    expect(host.history).toHaveBeenCalledTimes(1)
    c1.root.remove()
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()

    // Real upward wheel & key on 900/900 Home page also load earlier history.
    for (const trigger of [
      (c: Awaited<ReturnType<typeof setupHome>>) =>
        c.result.current.readerInput.scrollerProps.onWheel?.(
          asSynthetic<React.WheelEvent<HTMLDivElement>>({
            target: c.content,
            currentTarget: c.root,
            deltaY: -40,
            ctrlKey: false
          })
        ),
      (c: Awaited<ReturnType<typeof setupHome>>) =>
        c.result.current.readerInput.scrollerProps.onKeyDown?.(
          asSynthetic<React.KeyboardEvent<HTMLDivElement>>({
            target: c.content,
            currentTarget: c.root,
            key: 'ArrowUp',
            shiftKey: false,
            altKey: false,
            ctrlKey: false,
            metaKey: false,
            defaultPrevented: false,
            nativeEvent: { isComposing: false }
          })
        )
    ]) {
      const c = await setupHome()
      act(() => trigger(c))
      await settle(0)
      expect(host.history).toHaveBeenCalledTimes(1)
      c.root.remove()
      cleanup()
      resetStructuredAgentSessionReadOwnersForTests()
    }
  })
})
