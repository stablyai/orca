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

    // Returning to live tail restores hasNewer=false with bounded retention and never rewinds a newer live cursor.
    owner.apply({
      type: 'return-to-live',
      page: {
        ...structuredPage(depth + 101, depth + 300, false),
        liveCursor: { epoch: 'epoch', sequence: depth + 300 },
        working: true
      }
    })
    expect(owner.getState().hasNewer).toBe(false)
    expect(owner.getState().cursor).toEqual({ epoch: 'epoch', sequence: depth + 302 })
    expect(owner.getState().working).toBeUndefined()
    expect(owner.getState().retainedOwnItemLimit).toBe(MAX_RETAINED_OWN_ITEMS)
    expect(owner.getState().retainedItemCap).toBe(MAX_RETAINED_ITEMS)
  }

  expect(counts[0]!.reads).toBe(counts[1]!.reads)
  expect(counts[0]!.retained).toBe(counts[1]!.retained)
  expect(counts[0]!.inWindowCopies).toBe(counts[1]!.inWindowCopies)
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
