// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionHistoryPage } from '../../../../../../shared/agent-session/agent-session-wire'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  MAX_RETAINED_ITEMS,
  MAX_RETAINED_OWN_ITEMS
} from '../../../../../../shared/agent-session/view/structured-agent-session-item-retention'
import { readStructuredAgentSessionOlderPage } from '../../session/structured/read/structured-agent-session-older-page-read'
import { createStructuredAgentSessionReadHydrate } from '../../session/structured/read/structured-agent-session-read-hydrate'
import { createStructuredAgentSessionReadSnapshotStore } from '../../session/structured/read/structured-agent-session-read-snapshot-store'
import { createStructuredAgentSessionOlderPageLoader } from '../../session/structured/read/structured-agent-session-older-page-loader'

const { callStructured } = vi.hoisted(() => ({ callStructured: vi.fn() }))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: callStructured
}))

afterEach(() => {
  vi.resetAllMocks()
})

const cur = (sequence: number) => ({ epoch: 'epoch', sequence })

function structuredMessage(sequence: number, revision = 1): AgentJournalRenderItem {
  return {
    itemId: `item-${sequence}`,
    revision,
    sequence,
    observedAt: sequence,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: revision > 1 ? 'Updated reply' : 'A reply' }]
    }
  }
}

function structuredPage(
  from: number,
  through: number,
  hasNewer: boolean,
  overrides: Partial<AgentSessionHistoryPage> = {}
): AgentSessionHistoryPage {
  return {
    sessionId: 'session',
    epoch: 'epoch',
    direction: hasNewer ? 'before' : 'tail',
    items: Array.from({ length: through - from + 1 }, (_, i) => structuredMessage(from + i)),
    removedItemIds: [],
    submissions: [],
    window: { oldest: cur(from), newest: cur(through), nextCursor: cur(from) },
    hasOlder: from > 1,
    hasNewer,
    ...overrides
  }
}

function forwardPage(
  from: number,
  through: number,
  hasNewer: boolean,
  liveSeq: number,
  direction: AgentSessionHistoryPage['direction'] = 'after'
): AgentSessionHistoryPage {
  return structuredPage(from, through, hasNewer, {
    direction,
    window: { oldest: cur(from), newest: cur(through), nextCursor: cur(through) },
    liveCursor: cur(liveSeq)
  })
}

function liveBatch(
  sequence: number,
  item = structuredMessage(sequence)
): StructuredAgentSessionAction {
  return {
    type: 'event',
    event: {
      type: 'batch',
      sessionId: 'session',
      batch: { cursor: cur(sequence), items: [item], removedItemIds: [], submissions: [] }
    }
  }
}

function structuredOwner(depth: number) {
  let state: StructuredAgentSessionState = {
    ...EMPTY_STRUCTURED_AGENT_SESSION,
    epoch: 'epoch',
    cursor: cur(depth + 300),
    items: structuredPage(depth + 1, depth + 300, false).items,
    hasOlder: true,
    hasNewer: false
  }
  const apply = vi.fn((action: StructuredAgentSessionAction) => {
    state = reduceStructuredAgentSession(state, action)
  })
  return { apply, getState: () => state }
}

const makeHydrate = (owner: ReturnType<typeof structuredOwner>) =>
  createStructuredAgentSessionReadHydrate({
    target: { kind: 'local' },
    sessionId: 'session',
    getState: owner.getState,
    apply: owner.apply,
    setProviderSession: () => {}
  })

it('materializes a bounded window at N and 10N and keeps live-frame work independent of depth', async () => {
  const counts: { reads: number; retained: number; inWindowCopies: number }[] = []
  for (const depth of [2400, 24000] as const) {
    const owner = structuredOwner(depth)
    let reads = 0
    callStructured.mockImplementation(async (_target, method, request) => {
      expect(method).toBe('agentSession.history')
      expect(request.limit).toBe(200)
      reads++
      if (request.direction === 'before') {
        const through = Math.min(depth + 300, request.cursor.sequence - 1)
        const from = Math.max(1, through - request.limit + 1)
        return { ok: true, page: structuredPage(from, through, through < depth + 300) }
      }
      return { ok: true, page: structuredPage(depth + 101, depth + 300, false) }
    })

    expect(
      await readStructuredAgentSessionOlderPage({
        ...owner,
        target: { kind: 'local' },
        sessionId: 'session',
        shouldStop: () => false,
        find: { entryId: 'item-1', sequence: 1, signal: new AbortController().signal }
      })
    ).toBe('applied')

    const jumped = owner.getState()
    expect(reads).toBe(1)
    expect(owner.apply).toHaveBeenCalledTimes(1)
    expect(jumped.hasNewer).toBe(true)
    expect(jumped.items.length).toBeLessThanOrEqual(200)
    expect(jumped.items.some((item) => item.itemId === 'item-1')).toBe(true)
    expect(jumped.retainedOwnItemLimit).toBe(MAX_RETAINED_OWN_ITEMS)
    expect(jumped.retainedItemCap).toBe(MAX_RETAINED_ITEMS)
    expect(jumped.cursor).toEqual(cur(depth + 300))

    // Live append at tail preserves item-array identity while parked in deep window.
    const itemsBeforeLiveAppend = jumped.items
    owner.apply(liveBatch(depth + 301))
    expect(owner.getState().items).toBe(itemsBeforeLiveAppend)
    expect(owner.getState().cursor).toEqual(cur(depth + 301))

    // In-window revision copies only the bounded window.
    owner.apply(liveBatch(depth + 302, structuredMessage(1, 2)))
    expect(owner.getState().items[0]?.revision).toBe(2)
    expect(owner.getState().items.length).toBe(itemsBeforeLiveAppend.length)
    counts.push({
      reads,
      retained: owner.getState().items.length,
      inWindowCopies: owner.getState().items.length
    })

    // Stale or partial return-to-live pages must not replace items or clear hasNewer.
    const parkedItems = owner.getState().items
    owner.apply({
      type: 'return-to-live',
      page: structuredPage(depth + 101, depth + 300, false, {
        liveCursor: cur(depth + 300),
        working: true
      })
    })
    expect(owner.getState().hasNewer).toBe(true)
    expect(owner.getState().items).toBe(parkedItems)
    owner.apply({
      type: 'return-to-live',
      page: structuredPage(depth + 101, depth + 302, true, { liveCursor: cur(depth + 305) })
    })
    expect(owner.getState().hasNewer).toBe(true)
    expect(owner.getState().items).toBe(parkedItems)

    // Caught-up return-to-live restores hasNewer=false with bounded retention.
    owner.apply({
      type: 'return-to-live',
      page: structuredPage(depth + 103, depth + 302, false, {
        liveCursor: cur(depth + 302),
        working: false
      })
    })
    expect(owner.getState()).toMatchObject({
      hasNewer: false,
      cursor: cur(depth + 302),
      working: false,
      retainedOwnItemLimit: MAX_RETAINED_OWN_ITEMS,
      retainedItemCap: MAX_RETAINED_ITEMS
    })
  }
  expect(counts[0]).toEqual(counts[1])
})

it('returnToLive catches up across multi-page forward gaps without omitting newer items', async () => {
  const owner = structuredOwner(200)
  owner.apply({ type: 'history-window', page: structuredPage(1, 40, true) })
  owner.apply(liveBatch(850))

  callStructured.mockImplementation(async (_target, _method, request) => {
    if (request.direction === 'tail') {
      return { ok: true, page: forwardPage(301, 500, false, 500, 'tail') }
    }
    if (request.direction === 'after' && request.cursor.sequence === 500) {
      return { ok: true, page: forwardPage(501, 700, true, 850) }
    }
    if (request.direction === 'after' && request.cursor.sequence === 700) {
      return { ok: true, page: forwardPage(701, 850, false, 850) }
    }
    throw new Error(`unexpected history request: ${JSON.stringify(request)}`)
  })

  makeHydrate(owner).returnToLive(() => false)
  await vi.waitFor(() => {
    expect(owner.getState().hasNewer).toBe(false)
  })
  expect(callStructured).toHaveBeenCalledTimes(3)
  expect(owner.getState().cursor).toEqual(cur(850))
  expect(owner.getState().items.some((item) => item.itemId === 'item-700')).toBe(true)
  expect(owner.getState().items.some((item) => item.itemId === 'item-850')).toBe(true)
})

it('deep-link returnToLive catches up when a live batch arrives while the tail page is in flight', async () => {
  const owner = structuredOwner(2400)
  owner.apply({ type: 'history-window', page: structuredPage(1, 40, true) })
  const tailGate = Promise.withResolvers<{ ok: true; page: AgentSessionHistoryPage }>()
  callStructured.mockImplementation(async (_target, _method, request) => {
    if (request.direction === 'tail') {
      return tailGate.promise
    }
    if (request.direction === 'after' && request.cursor.sequence === 2700) {
      return { ok: true, page: forwardPage(2701, 2701, false, 2701) }
    }
    throw new Error(`unexpected history request: ${JSON.stringify(request)}`)
  })

  const pending = readStructuredAgentSessionOlderPage({
    ...owner,
    target: { kind: 'local' },
    sessionId: 'session',
    shouldStop: () => false,
    find: { entryId: 'item-2701', returnToLive: true, signal: new AbortController().signal }
  })
  owner.apply(liveBatch(2701))
  tailGate.resolve({ ok: true, page: forwardPage(2501, 2700, false, 2700, 'tail') })

  expect(await pending).toBe('applied')
  expect(owner.getState().hasNewer).toBe(false)
  expect(owner.getState().cursor).toEqual(cur(2701))
  expect(owner.getState().items.some((item) => item.itemId === 'item-2701')).toBe(true)
})

it('deep-link returnToLive restores the live tail in one RPC when parked in a historical window', async () => {
  const owner = structuredOwner(2400)
  owner.apply({ type: 'history-window', page: structuredPage(1, 40, true) })
  callStructured.mockResolvedValueOnce({ ok: true, page: structuredPage(2501, 2700, false) })
  expect(
    await readStructuredAgentSessionOlderPage({
      ...owner,
      target: { kind: 'local' },
      sessionId: 'session',
      shouldStop: () => false,
      find: { entryId: 'item-2699', returnToLive: true, signal: new AbortController().signal }
    })
  ).toBe('applied')
  expect(callStructured).toHaveBeenCalledTimes(1)
  expect(owner.getState().hasNewer).toBe(false)
  expect(owner.getState().items.some((item) => item.itemId === 'item-2699')).toBe(true)
})

it('structured Find discards a page that finishes after cancellation', async () => {
  const owner = structuredOwner(2000)
  const abort = new AbortController()
  const late = Promise.withResolvers<{ ok: true; page: AgentSessionHistoryPage }>()
  callStructured.mockReturnValue(late.promise)
  const pending = readStructuredAgentSessionOlderPage({
    ...owner,
    target: { kind: 'local' },
    sessionId: 'session',
    shouldStop: () => false,
    find: { entryId: 'item-1', sequence: 1, signal: abort.signal }
  })
  abort.abort()
  late.resolve({ ok: true, page: structuredPage(1, 40, true) })
  expect(await pending).toBe('superseded')
  expect(callStructured).toHaveBeenCalledTimes(1)
  expect(owner.apply).not.toHaveBeenCalled()
})

it('keeps hasNewer recoverable after a tail RPC failure and restores live tail on retry', async () => {
  const owner = structuredOwner(200)
  owner.apply({ type: 'history-window', page: structuredPage(1, 40, true) })
  callStructured.mockRejectedValueOnce(new Error('offline'))
  const hydrate = makeHydrate(owner)
  hydrate.returnToLive(() => false)
  await vi.waitFor(() => {
    expect(callStructured).toHaveBeenCalledTimes(1)
  })
  await Promise.resolve()
  expect(owner.getState().hasNewer).toBe(true)

  callStructured.mockResolvedValueOnce({
    ok: true,
    page: structuredPage(301, 500, false, { liveCursor: cur(500) })
  })
  hydrate.returnToLive(() => false)
  await vi.waitFor(() => {
    expect(owner.getState().hasNewer).toBe(false)
  })
  expect(owner.getState().cursor).toEqual(cur(500))
})

it('supersedes a hanging pre-reconnect returnToLive immediately when a new connection opens', async () => {
  const owner = structuredOwner(200)
  owner.apply({ type: 'history-window', page: structuredPage(1, 40, true) })
  const hangingTail = Promise.withResolvers<{ ok: true; page: AgentSessionHistoryPage }>()
  callStructured.mockReturnValueOnce(hangingTail.promise)
  callStructured.mockResolvedValueOnce({
    ok: true,
    page: structuredPage(301, 500, false, { liveCursor: cur(500) })
  })

  const hydrate = makeHydrate(owner)
  let generation = 1
  hydrate.returnToLive(() => generation !== 1)
  generation = 2
  hydrate.returnToLive(() => generation !== 2)
  await vi.waitFor(() => {
    expect(owner.getState().hasNewer).toBe(false)
  })
  expect(callStructured).toHaveBeenCalledTimes(2)
  hangingTail.resolve({ ok: true, page: structuredPage(101, 300, true) })
  await Promise.resolve()
  expect(owner.getState().hasNewer).toBe(false)
  expect(owner.getState().cursor).toEqual(cur(500))
})

it('cancels an in-flight returnToLive when newer historical navigation starts and retries automatically after stale tail', async () => {
  vi.useFakeTimers()
  try {
    const owner = structuredOwner(200)
    owner.apply({ type: 'history-window', page: structuredPage(1, 40, true) })
    const delayedTail = Promise.withResolvers<{ ok: true; page: AgentSessionHistoryPage }>()
    callStructured.mockReturnValueOnce(delayedTail.promise)

    const hydrate = makeHydrate(owner)
    hydrate.returnToLive(() => false)
    hydrate.cancelReturnToLive()
    owner.apply({ type: 'history-window', page: structuredPage(41, 80, true) })
    delayedTail.resolve({
      ok: true,
      page: structuredPage(301, 500, false, { liveCursor: cur(500) })
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(owner.getState().hasNewer).toBe(true)
    expect(owner.getState().items[0]?.itemId).toBe('item-41')

    owner.apply(liveBatch(501))
    let calls = 0
    callStructured.mockImplementation(async (_target, _method, request) => {
      calls += 1
      if (calls <= 6) {
        return { ok: true, page: forwardPage(301, 500, false, 500, request.direction) }
      }
      return { ok: true, page: structuredPage(302, 501, false, { liveCursor: cur(501) }) }
    })
    hydrate.returnToLive(() => false)
    await vi.advanceTimersByTimeAsync(0)
    expect(owner.getState().hasNewer).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(owner.getState().hasNewer).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('clears loadingOlder when a Find history-window replaces the window while loadOlder is in flight (STA-20598)', async () => {
  const store = createStructuredAgentSessionReadSnapshotStore({
    emit: () => {},
    observeActivity: () => {},
    canTrim: () => true
  })
  store.apply({
    type: 'history-page',
    page: structuredPage(301, 500, false, { hasOlder: true, liveCursor: cur(500) })
  })
  const loadOlder = createStructuredAgentSessionOlderPageLoader({
    target: { kind: 'local' },
    sessionId: 'session',
    getSnapshot: store.getSnapshot,
    setSnapshot: store.setSnapshot,
    apply: store.apply,
    captureHistoryReadGuard: () => {
      const generation = store.getSnapshot().olderHistoryGeneration
      return () => generation !== store.getSnapshot().olderHistoryGeneration
    }
  })

  const firstOlderRead = Promise.withResolvers<{ ok: true; page: AgentSessionHistoryPage }>()
  callStructured.mockReturnValueOnce(firstOlderRead.promise)
  const pendingOlder = loadOlder()
  expect(store.getSnapshot().loadingOlder).toBe(true)

  const windowGenBefore = store.getSnapshot().olderHistoryGeneration
  store.apply({
    type: 'history-window',
    page: structuredPage(101, 140, true, { hasOlder: true })
  })
  expect(store.getSnapshot().olderHistoryGeneration).toBe(windowGenBefore + 1)
  expect(store.getSnapshot().loadingOlder).toBe(false)

  firstOlderRead.resolve({ ok: true, page: structuredPage(201, 300, true) })
  expect(await pendingOlder).toBe('superseded')
  expect(store.getSnapshot().loadingOlder).toBe(false)

  // Upward paging remains available immediately after the search jump.
  callStructured.mockResolvedValueOnce({
    ok: true,
    page: structuredPage(61, 100, true, { hasOlder: true })
  })
  expect(await loadOlder()).toBe('applied')
  expect(store.getSnapshot().loadingOlder).toBe(false)
  expect(store.getSnapshot().state.items[0]?.itemId).toBe('item-61')

  // Direct Find jump via loadOlder(find) also leaves loadingOlder cleared.
  callStructured.mockResolvedValueOnce({
    ok: true,
    page: structuredPage(1, 40, true, { hasOlder: false })
  })
  expect(
    await loadOlder({ entryId: 'item-10', sequence: 10, signal: new AbortController().signal })
  ).toBe('applied')
  expect(store.getSnapshot().loadingOlder).toBe(false)
  expect(store.getSnapshot().state.items[0]?.itemId).toBe('item-1')
})

it('preserves return-to-live retry budget across retry callbacks under persistent RPC failure (STA-20599)', async () => {
  vi.useFakeTimers()
  try {
    const owner = structuredOwner(200)
    owner.apply({ type: 'history-window', page: structuredPage(1, 40, true) })
    callStructured.mockRejectedValue(new Error('persistent rpc failure'))

    const hydrate = makeHydrate(owner)
    hydrate.returnToLive(() => false)
    await vi.advanceTimersByTimeAsync(0)
    expect(callStructured).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(callStructured).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(callStructured).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(callStructured).toHaveBeenCalledTimes(4)

    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(callStructured).toHaveBeenCalledTimes(4)

    // Subsequent automatic live-event recovery respects the spent budget.
    hydrate.recoverLiveTail(() => false, false)
    await vi.advanceTimersByTimeAsync(0)
    expect(callStructured).toHaveBeenCalledTimes(4)

    // Explicit click or reconnect resets the budget and recovers.
    callStructured.mockResolvedValueOnce({
      ok: true,
      page: structuredPage(301, 500, false, { liveCursor: cur(500) })
    })
    hydrate.recoverLiveTail(() => false, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(callStructured).toHaveBeenCalledTimes(5)
    expect(owner.getState().hasNewer).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
