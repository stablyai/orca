// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionHistoryPage } from '../../../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionAction } from '../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { LoadNativeChatOlderHistory } from '../history/native-chat-pagination'
import { readStructuredAgentSessionOlderPage } from '../../session/structured/read/structured-agent-session-older-page-read'
import { createStructuredAgentSessionReadHydrate } from '../../session/structured/read/structured-agent-session-read-hydrate'
import { createStructuredAgentSessionReadSnapshotStore } from '../../session/structured/read/structured-agent-session-read-snapshot-store'
import { createStructuredAgentSessionOlderPageLoader } from '../../session/structured/read/structured-agent-session-older-page-loader'
import { useStructuredAgentSessionHistoryWindow } from '../../session/structured/read/use-structured-agent-session-history-window'
import type { StructuredAgentSessionReadOwner } from '../../session/structured/read/structured-agent-session-read-owner-contract'
const { callStructured } = vi.hoisted(() => ({ callStructured: vi.fn() }))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: callStructured
}))
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  vi.useRealTimers()
})
const LOCAL = { kind: 'local' as const }
const noop = () => {}
const sig = () => new AbortController().signal
const cur = (sequence: number) => ({ epoch: 'epoch', sequence })
const msg = (sequence: number, revision = 1): AgentJournalRenderItem => ({
  itemId: `item-${sequence}`,
  revision,
  sequence,
  observedAt: sequence,
  body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: `R${sequence}` }] }
})
const pageOf = (
  from: number,
  through: number,
  hasNewer: boolean,
  overrides?: Partial<AgentSessionHistoryPage>
): AgentSessionHistoryPage => ({
  sessionId: 's',
  epoch: 'epoch',
  direction: hasNewer ? 'before' : 'tail',
  items: Array.from({ length: through - from + 1 }, (_, i) => msg(from + i)),
  removedItemIds: [],
  submissions: [],
  window: { oldest: cur(from), newest: cur(through), nextCursor: cur(from) },
  hasOlder: from > 1,
  hasNewer,
  ...overrides
})
function ownerAt(depth: number, guardGeneration = false) {
  const store = createStructuredAgentSessionReadSnapshotStore({
    emit: noop,
    observeActivity: noop,
    canTrim: () => true,
    onHistoryWindow: noop,
    onSnapshotChanged: noop
  })
  store.apply({ type: 'history-page', page: pageOf(depth + 1, depth + 300, false) })
  return {
    ...store,
    getState: () => store.getSnapshot().state,
    loader: createStructuredAgentSessionOlderPageLoader({
      target: LOCAL,
      sessionId: 's',
      getSnapshot: store.getSnapshot,
      setSnapshot: store.setSnapshot,
      apply: store.apply,
      captureHistoryReadGuard: () => {
        const gen = store.getSnapshot().olderHistoryGeneration
        return () => guardGeneration && store.getSnapshot().olderHistoryGeneration !== gen
      }
    })
  }
}
const batchEvent = (sequence: number): StructuredAgentSessionAction => ({
  type: 'event',
  event: {
    type: 'batch',
    sessionId: 's',
    batch: { cursor: cur(sequence), items: [msg(sequence)], removedItemIds: [], submissions: [] }
  }
})
const readPage = (
  o: ReturnType<typeof ownerAt>,
  find: Parameters<typeof readStructuredAgentSessionOlderPage>[0]['find']
) =>
  readStructuredAgentSessionOlderPage({
    target: LOCAL,
    sessionId: 's',
    getState: o.getState,
    apply: o.apply,
    shouldStop: () => false,
    find
  })
const historyReply = (page: AgentSessionHistoryPage) => ({ ok: true, page })
async function assertSupersededSignals(load: LoadNativeChatOlderHistory) {
  const reply = Promise.withResolvers<ReturnType<typeof historyReply>>()
  callStructured.mockReset().mockReturnValue(reply.promise)
  const external = new AbortController()
  const jumps = Array.from({ length: 10 }, (_, i) =>
    load({ entryId: `item-${i + 10}`, sequence: i + 10, signal: external.signal })
  )
  const aborted = () => callStructured.mock.calls.map(([, , , options]) => options?.signal?.aborted)
  expect(aborted()).toEqual([...Array<boolean>(9).fill(true), false])
  external.abort()
  expect(aborted()).toEqual(Array<boolean>(10).fill(true))
  reply.resolve(historyReply(pageOf(1, 250, true)))
  expect(await Promise.all(jumps)).toEqual(Array(10).fill('superseded'))
}

it('materializes bounded windows at N/10N, clears loadingOlder (STA-20598), and admits successors on cancel', async () => {
  for (const depth of [2400, 24000] as const) {
    const o = ownerAt(depth)
    callStructured.mockResolvedValueOnce(historyReply(pageOf(1, 200, true)))
    expect(await readPage(o, { entryId: 'item-50', sequence: 50, signal: sig() })).toBe('applied')
    const before = o.getState().items
    o.apply(batchEvent(depth + 301))
    expect(o.getState().items).toBe(before)
  }
  const older = Promise.withResolvers<ReturnType<typeof historyReply>>()
  callStructured
    .mockReset()
    .mockReturnValueOnce(older.promise)
    .mockResolvedValueOnce(historyReply(pageOf(1, 9, true)))
  const s1 = ownerAt(300, true)
  const p = s1.loader()
  expect(s1.getSnapshot().loadingOlder).toBe(true)
  s1.apply({ type: 'history-window', page: pageOf(10, 60, true) })
  expect(s1.getSnapshot().loadingOlder).toBe(false)
  older.resolve(historyReply(pageOf(200, 299, false)))
  expect(await p).toBe('superseded')
  expect(await s1.loader()).toBe('applied')
  expect(s1.getSnapshot().state.items[0]!.itemId).toBe('item-1')
  await assertSupersededSignals(ownerAt(300).loader)
})

it('preserves return-to-live retry budget (STA-20599), filters pre-window catch-up, and isolates per-pane windows', async () => {
  vi.useFakeTimers()
  const o = ownerAt(300)
  o.apply({ type: 'history-window', page: pageOf(1, 50, true) })
  callStructured.mockRejectedValue(new Error('rpc down'))
  const hydrate = createStructuredAgentSessionReadHydrate({
    target: LOCAL,
    sessionId: 's',
    getState: o.getState,
    apply: o.apply,
    setProviderSession: noop
  })
  await hydrate.returnToLive(() => false, 'automatic')
  for (const d of [1000, 2000, 4000, 60_000]) {
    await vi.advanceTimersByTimeAsync(d)
  }
  expect(callStructured).toHaveBeenCalledTimes(4)
  await hydrate.returnToLive(() => false, 'automatic')
  expect(callStructured).toHaveBeenCalledTimes(4)
  callStructured.mockReset()
  const rtl = ownerAt(900)
  rtl.apply({ type: 'history-window', page: pageOf(1, 50, true) })
  rtl.apply(batchEvent(1205))
  callStructured
    .mockResolvedValueOnce(historyReply(pageOf(900, 1200, false, { liveCursor: cur(1200) })))
    .mockResolvedValueOnce(
      historyReply(
        pageOf(1201, 1205, false, {
          direction: 'after',
          items: [msg(10, 2), ...pageOf(1201, 1205, false).items],
          window: { oldest: cur(10), newest: cur(1205), nextCursor: cur(1205) },
          liveCursor: cur(1205)
        })
      )
    )
  expect(await readPage(rtl, { entryId: '', returnToLive: true, signal: sig() })).toBe('applied')
  expect(rtl.getState().items[0]!.sequence).toBe(900)
  const shared = ownerAt(300)
  const fakeOwner: StructuredAgentSessionReadOwner = {
    getSnapshot: shared.getSnapshot,
    subscribe: () => noop,
    retain: () => noop,
    activate: () => noop,
    loadOlder: async () => 'applied',
    subscribeCommandsChanged: () => noop,
    trackSend: () => ({ issue: noop, settle: noop }),
    publishCreated: noop,
    retainHistory: () => noop,
    trimHistory: noop,
    admit: async () => {},
    dispose: noop
  }
  const args = {
    sessionId: 's',
    target: LOCAL,
    owner: fakeOwner,
    ownerState: shared.getState(),
    ownerLoadingOlder: false,
    ownerGeneration: 0
  }
  const paneA = renderHook(() => useStructuredAgentSessionHistoryWindow(args))
  const paneB = renderHook(() => useStructuredAgentSessionHistoryWindow(args))
  const find = { entryId: 'item-110', sequence: 110, signal: sig() }
  await act(async () => {
    callStructured.mockResolvedValue(historyReply(pageOf(101, 150, true)))
    await paneA.result.current.loadOlder(find)
    await paneB.result.current.loadOlder(find)
    for (const from of [51, 1]) {
      callStructured.mockResolvedValueOnce(historyReply(pageOf(from, from + 49, false)))
      await paneA.result.current.loadOlder()
    }
  })
  expect(paneA.result.current.state.items[0]!.sequence).toBe(1)
  expect(paneA.result.current.inHistoryWindow).toBe(true)
  act(() => paneA.result.current.trimHistory())
  expect(paneA.result.current.inHistoryWindow).toBe(false)
  expect(paneA.result.current.state.items).toBe(shared.getState().items)
  expect(paneB.result.current.state.items[0]!.sequence).toBe(101)
  expect(shared.getState().hasNewer).toBe(false)
  await act(() => assertSupersededSignals(paneA.result.current.loadOlder))
})
