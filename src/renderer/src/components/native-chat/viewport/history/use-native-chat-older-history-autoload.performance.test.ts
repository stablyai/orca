// @vitest-environment happy-dom
// Perf contract: a chat returned to reads no older page before its newest rows arrive (#70494).
import { act, cleanup, renderHook } from '@testing-library/react'
import { useEffect, useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionHistoryPage,
  AgentSessionSubscribeEvent
} from '#shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { getStructuredAgentSessionReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner'
import { resetStructuredAgentSessionReadOwnersForTests } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-registry'
import type { AppState } from '@/store/types'
import { useNativeChatHistoryJump } from '../navigation/use-native-chat-history-jump'
import { useNativeChatOlderHistoryAutoload } from './use-native-chat-older-history-autoload'

type BeforeRead = { direction: 'before'; cursor: { sequence: number }; limit: number }
type Deliver = (event: AgentSessionSubscribeEvent) => void
type OnError = (error: Error) => void

const host = vi.hoisted(() => ({ history: vi.fn(), subscribe: vi.fn() }))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: async (_target: unknown, method: string, params: unknown) =>
    method === 'agentSession.history' ? host.history(params) : { ok: true }
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSession: host.subscribe
}))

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

/** The sentinel of a page too short to scroll is always in view. */
class AlwaysInViewObserver {
  static created = 0
  constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {
    AlwaysInViewObserver.created++
  }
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

function stream(): { deliver: Deliver; fail: OnError } {
  const [, , deliver, fail] = host.subscribe.mock.lastCall!
  return { deliver, fail }
}

function showTranscript(owner: ReturnType<typeof getStructuredAgentSessionReadOwner>) {
  const root = document.createElement('div')
  const sentinel = document.createElement('div')
  const work = { commits: 0 }
  const view = renderHook(() => {
    const snapshot = useSyncExternalStore(owner.subscribe, owner.getSnapshot)
    const history = useNativeChatOlderHistoryAutoload({
      scrollRef: { current: root },
      historyKey: `chat:${snapshot.olderHistoryGeneration}`,
      isVisible: true,
      hasMore: snapshot.state.hasOlder,
      awaitsCurrent: !snapshot.current,
      catchUpFailed: snapshot.catchUpFailed,
      loadingEarlier: snapshot.loadingOlder,
      loadEarlier: owner.loadOlder
    })
    const { sentinelRef } = history
    useEffect(() => sentinelRef(sentinel), [sentinelRef])
    useEffect(() => {
      work.commits++
    })
    return history
  })
  return { view, root, work }
}

describe('older history on return to a chat', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('IntersectionObserver', AlwaysInViewObserver)
    AlwaysInViewObserver.created = 0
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
    let answerLeftover = (_page: unknown): void => {}
    host.history.mockReturnValueOnce(new Promise((resolve) => (answerLeftover = resolve)))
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
    host.history.mockImplementation(async (read: BeforeRead) => beforePage(read, 340))
    showTranscript(owner)
    owner.activate(EFFECTS)
    answerLeftover(beforePage({ direction: 'before', cursor: { sequence: 261 }, limit: 200 }, 300))
    // Past the one-second cap on holding catch-up frames.
    await settle(5000)
    expect(shown).toEqual([[261, 300]])

    stream().deliver(missedRows(301, 340))
    await settle(100)
    expect(shown.slice(0, 3)).toEqual([
      [261, 300],
      [261, 340],
      [61, 340]
    ])
  })

  it('offers older rows by hand once catching up loses contact, and stops when current', async () => {
    const { owner, leave } = await keptChat(261, 300)
    leave()
    const { view } = showTranscript(owner)
    owner.activate(EFFECTS)
    await settle(5000)
    expect(view.result.current.isAutoLoadEnabled).toBe(true)

    stream().fail(new Error('socket closed'))
    await settle(0)
    expect(view.result.current.isAutoLoadEnabled).toBe(false)
    host.history.mockImplementation(async (read: BeforeRead) => beforePage(read, 300))
    act(() => view.result.current.loadEarlierManually())
    await settle(0)
    expect(owner.getSnapshot().state.items[0]!.sequence).toBe(61)

    await settle(1000)
    stream().deliver(missedRows(301, 340))
    await settle(0)
    expect(view.result.current.isAutoLoadEnabled).toBe(true)
  })

  it('pages for a saved reading position only once current, and answers a page-free lookup at once', async () => {
    const loadEarlier = vi.fn(async () => 'exhausted' as const)
    const settled = vi.fn()
    const { result, rerender } = renderHook(
      ({ readCurrent }) =>
        useNativeChatHistoryJump({
          step: () => 'page',
          sessionKey: 'chat',
          readCurrent,
          isVisible: true,
          loadEarlier
        }),
      { initialProps: { readCurrent: false } }
    )
    act(() => result.current.start({ kind: 'item', id: 'row', budget: { pages: 0 } }, settled))
    await settle(0)
    expect(settled).toHaveBeenLastCalledWith('budget-exhausted')

    act(() => result.current.start({ kind: 'item', id: 'row', budget: { pages: 3 } }, settled))
    await settle(5000)
    expect(loadEarlier).not.toHaveBeenCalled()
    rerender({ readCurrent: true })
    await settle(0)
    expect(loadEarlier).toHaveBeenCalledTimes(1)
    expect(settled).toHaveBeenLastCalledWith('missing')
  })

  it.each([300, 3_000, 30_000])(
    'sends no older read and adds no commit per scroll or publication while catching up over %i rows',
    async (size) => {
      const { owner, leave } = await keptChat(1_001, 1_000 + size)
      leave()
      host.history.mockReturnValue(new Promise(() => {}))
      const { root, work } = showTranscript(owner)
      owner.activate(EFFECTS)
      await settle(5000)
      const before = work.commits
      for (let index = 1; index <= 20; index++) {
        root.dispatchEvent(new Event('scroll'))
        stream().deliver(missedRows(1_000 + size + index, 1_000 + size + index, true))
        await settle(100)
      }
      expect(host.history).toHaveBeenCalledTimes(0)
      expect(AlwaysInViewObserver.created).toBe(0)
      expect(work.commits - before).toBe(20)

      stream().deliver(missedRows(1_021 + size, 1_021 + size))
      await settle(100)
      expect(host.history).toHaveBeenCalledTimes(1)
      expect(AlwaysInViewObserver.created).toBe(1)
    }
  )
})
