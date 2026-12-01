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

const { callStructured } = vi.hoisted(() => ({ callStructured: vi.fn() }))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: callStructured
}))

afterEach(() => {
  vi.resetAllMocks()
})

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

function structuredPage(from: number, through: number, hasNewer: boolean): AgentSessionHistoryPage {
  return {
    sessionId: 'session',
    epoch: 'epoch',
    direction: hasNewer ? 'before' : 'tail',
    items: Array.from({ length: through - from + 1 }, (_, index) =>
      structuredMessage(from + index)
    ),
    removedItemIds: [],
    submissions: [],
    window: {
      oldest: { epoch: 'epoch', sequence: from },
      newest: { epoch: 'epoch', sequence: through },
      nextCursor: { epoch: 'epoch', sequence: from }
    },
    hasOlder: from > 1,
    hasNewer
  }
}

function structuredOwner(depth: number) {
  let state: StructuredAgentSessionState = {
    ...EMPTY_STRUCTURED_AGENT_SESSION,
    epoch: 'epoch',
    cursor: { epoch: 'epoch', sequence: depth + 300 },
    items: structuredPage(depth + 1, depth + 300, false).items,
    hasOlder: true,
    hasNewer: false
  }
  const apply = vi.fn((action: StructuredAgentSessionAction) => {
    state = reduceStructuredAgentSession(state, action)
  })
  return {
    apply,
    getState: () => state
  }
}

it('materializes a bounded window at N and 10N and keeps live-frame work independent of depth', async () => {
  const counts: { depth: number; reads: number; retained: number; inWindowCopies: number }[] = []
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

    // Deep jump to the oldest message (sequence 1) materializes one bounded window.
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
    expect(jumped.cursor).toEqual({ epoch: 'epoch', sequence: depth + 300 })

    // Live append at the tail does zero item array copies while parked in the deep window.
    const itemsBeforeLiveAppend = jumped.items
    owner.apply({
      type: 'event',
      event: {
        type: 'batch',
        sessionId: 'session',
        batch: {
          cursor: { epoch: 'epoch', sequence: depth + 301 },
          items: [structuredMessage(depth + 301)],
          removedItemIds: [],
          submissions: []
        }
      }
    })
    const afterLiveAppend = owner.getState()
    expect(afterLiveAppend.items).toBe(itemsBeforeLiveAppend)
    expect(afterLiveAppend.cursor).toEqual({ epoch: 'epoch', sequence: depth + 301 })

    // In-window revision copies only the bounded window, independent of total conversation depth.
    owner.apply({
      type: 'event',
      event: {
        type: 'batch',
        sessionId: 'session',
        batch: {
          cursor: { epoch: 'epoch', sequence: depth + 302 },
          items: [structuredMessage(1, 2)],
          removedItemIds: [],
          submissions: []
        }
      }
    })
    const afterInWindowRevision = owner.getState()
    expect(afterInWindowRevision.items[0]?.revision).toBe(2)
    expect(afterInWindowRevision.items.length).toBe(itemsBeforeLiveAppend.length)

    counts.push({
      depth,
      reads,
      retained: afterInWindowRevision.items.length,
      inWindowCopies: afterInWindowRevision.items.length
    })

    // Stale or partial return-to-live pages must not replace items or clear hasNewer.
    const parkedItems = owner.getState().items
    owner.apply({
      type: 'return-to-live',
      page: {
        ...structuredPage(depth + 101, depth + 300, false),
        liveCursor: { epoch: 'epoch', sequence: depth + 300 },
        working: true
      }
    })
    expect(owner.getState().hasNewer).toBe(true)
    expect(owner.getState().items).toBe(parkedItems)
    expect(owner.getState().cursor).toEqual({ epoch: 'epoch', sequence: depth + 302 })

    owner.apply({
      type: 'return-to-live',
      page: {
        ...structuredPage(depth + 101, depth + 302, true),
        liveCursor: { epoch: 'epoch', sequence: depth + 305 }
      }
    })
    expect(owner.getState().hasNewer).toBe(true)
    expect(owner.getState().items).toBe(parkedItems)

    // Caught-up return-to-live restores hasNewer=false with bounded retention.
    owner.apply({
      type: 'return-to-live',
      page: {
        ...structuredPage(depth + 103, depth + 302, false),
        liveCursor: { epoch: 'epoch', sequence: depth + 302 },
        working: false
      }
    })
    expect(owner.getState().hasNewer).toBe(false)
    expect(owner.getState().cursor).toEqual({ epoch: 'epoch', sequence: depth + 302 })
    expect(owner.getState().working).toBe(false)
    expect(owner.getState().retainedOwnItemLimit).toBe(MAX_RETAINED_OWN_ITEMS)
    expect(owner.getState().retainedItemCap).toBe(MAX_RETAINED_ITEMS)
  }

  expect(counts[0]!.reads).toBe(counts[1]!.reads)
  expect(counts[0]!.retained).toBe(counts[1]!.retained)
  expect(counts[0]!.inWindowCopies).toBe(counts[1]!.inWindowCopies)
})

it('returnToLive catches up across multi-page forward gaps without omitting newer items', async () => {
  const owner = structuredOwner(200)
  // Park in an old window while live cursor advances to 850 (350 events ahead of a stale tail at 500).
  owner.apply({ type: 'history-window', page: structuredPage(1, 40, true) })
  owner.apply({
    type: 'event',
    event: {
      type: 'batch',
      sessionId: 'session',
      batch: {
        cursor: { epoch: 'epoch', sequence: 850 },
        items: [structuredMessage(850)],
        removedItemIds: [],
        submissions: []
      }
    }
  })

  callStructured.mockImplementation(async (_target, _method, request) => {
    if (request.direction === 'tail') {
      return {
        ok: true,
        page: {
          ...structuredPage(301, 500, false),
          window: {
            oldest: { epoch: 'epoch', sequence: 301 },
            newest: { epoch: 'epoch', sequence: 500 },
            nextCursor: { epoch: 'epoch', sequence: 500 }
          },
          liveCursor: { epoch: 'epoch', sequence: 500 }
        }
      }
    }
    if (request.direction === 'after' && request.cursor.sequence === 500) {
      // Partial forward page: only covers 501..700 while host liveCursor is already 850.
      return {
        ok: true,
        page: {
          ...structuredPage(501, 700, true),
          direction: 'after',
          window: {
            oldest: { epoch: 'epoch', sequence: 501 },
            newest: { epoch: 'epoch', sequence: 700 },
            nextCursor: { epoch: 'epoch', sequence: 700 }
          },
          liveCursor: { epoch: 'epoch', sequence: 850 },
          hasNewer: true
        }
      }
    }
    if (request.direction === 'after' && request.cursor.sequence === 700) {
      return {
        ok: true,
        page: {
          ...structuredPage(701, 850, false),
          direction: 'after',
          window: {
            oldest: { epoch: 'epoch', sequence: 701 },
            newest: { epoch: 'epoch', sequence: 850 },
            nextCursor: { epoch: 'epoch', sequence: 850 }
          },
          liveCursor: { epoch: 'epoch', sequence: 850 },
          hasNewer: false
        }
      }
    }
    throw new Error(`unexpected history request: ${JSON.stringify(request)}`)
  })

  const hydrate = createStructuredAgentSessionReadHydrate({
    target: { kind: 'local' },
    sessionId: 'session',
    getState: owner.getState,
    apply: owner.apply,
    setProviderSession: () => {}
  })
  hydrate.returnToLive(() => false)
  await vi.waitFor(() => {
    expect(owner.getState().hasNewer).toBe(false)
  })
  expect(callStructured).toHaveBeenCalledTimes(3)
  expect(owner.getState().cursor).toEqual({ epoch: 'epoch', sequence: 850 })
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
      return {
        ok: true,
        page: {
          ...structuredPage(2701, 2701, false),
          direction: 'after',
          window: {
            oldest: { epoch: 'epoch', sequence: 2701 },
            newest: { epoch: 'epoch', sequence: 2701 },
            nextCursor: { epoch: 'epoch', sequence: 2701 }
          },
          liveCursor: { epoch: 'epoch', sequence: 2701 },
          hasNewer: false
        }
      }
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
  // Live message 2701 arrives while the tail RPC (captured at 2700) is still in flight.
  owner.apply({
    type: 'event',
    event: {
      type: 'batch',
      sessionId: 'session',
      batch: {
        cursor: { epoch: 'epoch', sequence: 2701 },
        items: [structuredMessage(2701)],
        removedItemIds: [],
        submissions: []
      }
    }
  })
  tailGate.resolve({
    ok: true,
    page: {
      ...structuredPage(2501, 2700, false),
      window: {
        oldest: { epoch: 'epoch', sequence: 2501 },
        newest: { epoch: 'epoch', sequence: 2700 },
        nextCursor: { epoch: 'epoch', sequence: 2700 }
      },
      liveCursor: { epoch: 'epoch', sequence: 2700 }
    }
  })

  expect(await pending).toBe('applied')
  expect(owner.getState().hasNewer).toBe(false)
  expect(owner.getState().cursor).toEqual({ epoch: 'epoch', sequence: 2701 })
  expect(owner.getState().items.some((item) => item.itemId === 'item-2701')).toBe(true)
})

it('deep-link returnToLive restores the live tail in one RPC when parked in a historical window', async () => {
  const owner = structuredOwner(2400)
  owner.apply({ type: 'history-window', page: structuredPage(1, 40, true) })
  expect(owner.getState().hasNewer).toBe(true)
  callStructured.mockResolvedValueOnce({
    ok: true,
    page: structuredPage(2501, 2700, false)
  })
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
  expect(callStructured).toHaveBeenCalledWith(
    { kind: 'local' },
    'agentSession.history',
    expect.objectContaining({ direction: 'tail', limit: 200 })
  )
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
  expect(owner.getState().hasNewer).toBe(true)

  callStructured.mockRejectedValueOnce(new Error('offline'))
  const hydrate = createStructuredAgentSessionReadHydrate({
    target: { kind: 'local' },
    sessionId: 'session',
    getState: owner.getState,
    apply: owner.apply,
    setProviderSession: () => {}
  })
  hydrate.returnToLive(() => false)
  await vi.waitFor(() => {
    expect(callStructured).toHaveBeenCalledTimes(1)
  })
  await Promise.resolve()
  // Failed return-to-live leaves hasNewer=true so the Jump-to-latest button stays visible.
  expect(owner.getState().hasNewer).toBe(true)

  // Explicit retry or reconnect contact restores the live tail.
  callStructured.mockResolvedValueOnce({
    ok: true,
    page: {
      ...structuredPage(301, 500, false),
      liveCursor: { epoch: 'epoch', sequence: 500 }
    }
  })
  hydrate.returnToLive(() => false)
  await vi.waitFor(() => {
    expect(owner.getState().hasNewer).toBe(false)
  })
  expect(owner.getState().cursor).toEqual({ epoch: 'epoch', sequence: 500 })
})

it('supersedes a hanging pre-reconnect returnToLive immediately when a new connection opens', async () => {
  const owner = structuredOwner(200)
  owner.apply({ type: 'history-window', page: structuredPage(1, 40, true) })
  const hangingTail = Promise.withResolvers<{ ok: true; page: AgentSessionHistoryPage }>()
  callStructured.mockReturnValueOnce(hangingTail.promise)
  callStructured.mockResolvedValueOnce({
    ok: true,
    page: {
      ...structuredPage(301, 500, false),
      liveCursor: { epoch: 'epoch', sequence: 500 }
    }
  })

  const hydrate = createStructuredAgentSessionReadHydrate({
    target: { kind: 'local' },
    sessionId: 'session',
    getState: owner.getState,
    apply: owner.apply,
    setProviderSession: () => {}
  })
  let generation = 1
  hydrate.returnToLive(() => generation !== 1)
  // Reconnect advances generation while the old tail RPC is still hanging.
  generation = 2
  hydrate.returnToLive(() => generation !== 2)
  await vi.waitFor(() => {
    expect(owner.getState().hasNewer).toBe(false)
  })
  expect(callStructured).toHaveBeenCalledTimes(2)
  // Resolving the stale pre-reconnect RPC afterward must not revert state.
  hangingTail.resolve({ ok: true, page: structuredPage(101, 300, true) })
  await Promise.resolve()
  expect(owner.getState().hasNewer).toBe(false)
  expect(owner.getState().cursor).toEqual({ epoch: 'epoch', sequence: 500 })
})

it('cancels an in-flight returnToLive when newer historical navigation starts and retries automatically after stale tail', async () => {
  vi.useFakeTimers()
  try {
    const owner = structuredOwner(200)
    owner.apply({ type: 'history-window', page: structuredPage(1, 40, true) })
    const delayedTail = Promise.withResolvers<{ ok: true; page: AgentSessionHistoryPage }>()
    callStructured.mockReturnValueOnce(delayedTail.promise)

    const hydrate = createStructuredAgentSessionReadHydrate({
      target: { kind: 'local' },
      sessionId: 'session',
      getState: owner.getState,
      apply: owner.apply,
      setProviderSession: () => {}
    })
    hydrate.returnToLive(() => false)
    // User selects another historical Find window before the tail RPC finishes.
    hydrate.cancelReturnToLive()
    owner.apply({ type: 'history-window', page: structuredPage(41, 80, true) })
    delayedTail.resolve({
      ok: true,
      page: {
        ...structuredPage(301, 500, false),
        liveCursor: { epoch: 'epoch', sequence: 500 }
      }
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(owner.getState().hasNewer).toBe(true)
    expect(owner.getState().items[0]?.itemId).toBe('item-41')

    // Stale tail followed by quiet stream: one-shot retry timer finishes recovery with zero recurring wakeups.
    owner.apply({
      type: 'event',
      event: {
        type: 'batch',
        sessionId: 'session',
        batch: {
          cursor: { epoch: 'epoch', sequence: 501 },
          items: [structuredMessage(501)],
          removedItemIds: [],
          submissions: []
        }
      }
    })
    let calls = 0
    callStructured.mockImplementation(async (_target, _method, request) => {
      calls += 1
      if (calls <= 6) {
        // Initial tail + 4 forward catch-up + fresh tail all behind 501 -> returns stale.
        return {
          ok: true,
          page: {
            ...structuredPage(301, 500, false),
            direction: request.direction,
            window: {
              oldest: { epoch: 'epoch', sequence: 301 },
              newest: { epoch: 'epoch', sequence: 500 },
              nextCursor: { epoch: 'epoch', sequence: 500 }
            },
            liveCursor: { epoch: 'epoch', sequence: 500 }
          }
        }
      }
      return {
        ok: true,
        page: {
          ...structuredPage(302, 501, false),
          liveCursor: { epoch: 'epoch', sequence: 501 }
        }
      }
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
