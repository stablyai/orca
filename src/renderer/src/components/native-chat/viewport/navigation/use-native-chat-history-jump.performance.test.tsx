// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionHistoryPage } from '../../../../../../shared/agent-session/agent-session-wire'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatReadSessionResult } from '../../../../../../preload/api/native-chat/native-chat-api'
import { getNativeChatSessionTransport } from '../../session/terminal/read/native-chat-session-transport'
import type { ReadState } from '../../session/terminal/read/native-chat-live-session-contract'
import { useNativeChatTranscriptLifecycle } from '../../session/terminal/read/use-native-chat-transcript-lifecycle'
import { readStructuredAgentSessionOlderPage } from '../../session/structured/read/structured-agent-session-older-page-read'
import { useNativeChatOlderHistory } from '../history/use-native-chat-older-history'

const { call, callStructured } = vi.hoisted(() => ({ call: vi.fn(), callStructured: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: call }))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: callStructured
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

function terminalMessage(index: number): NativeChatMessage {
  return {
    id: `message-${index}`,
    role: 'assistant',
    blocks: [{ type: 'text', text: 'A reply' }],
    timestamp: null,
    source: 'transcript',
    transcriptOrder: index
  }
}

function wireTerminalReader(
  read: (cursor: number, width: number) => Promise<NativeChatReadSessionResult>
): void {
  vi.stubGlobal('api', {
    nativeChat: {
      readSession: (
        _agent: string,
        _session: string,
        limit: number,
        _path: unknown,
        options: { beforeOffset: number }
      ) => read(options.beforeOffset, limit)
    }
  })
  call.mockImplementation((_target, method, params) => {
    expect(method).toBe('nativeChat.readSession')
    return read(params.beforeOffset, params.limit)
  })
}

function mountTerminal(initial: number, paired: boolean, trimmed = false) {
  const transport = getNativeChatSessionTransport(paired ? 'paired-host' : null)
  const published = vi.fn()
  const hook = renderHook(() => {
    const [tail] = useState(() =>
      Array.from({ length: 300 }, (_, index) => terminalMessage(initial + index))
    )
    const [read, setRead] = useState<ReadState>({ phase: 'ready', messages: trimmed ? [] : tail })
    const [hasMore, setHasMore] = useState(true)
    const [, setLoadingEarlier] = useState(false)
    const liveTailRef = useRef<{ list: readonly NativeChatMessage[] }>({
      list: trimmed ? tail : []
    })
    const [, transcriptLifecycleControl] = useNativeChatTranscriptLifecycle()
    const load = useNativeChatOlderHistory({
      agent: 'claude',
      sessionId: 'session',
      transport,
      hasMore,
      read,
      liveTailRef,
      olderHistoryGeneration: 0,
      transcriptLifecycleControl,
      limitRef: useRef(300),
      latestEnabled: useRef(true),
      latestSessionId: useRef('session'),
      latestTransport: useRef(transport),
      transcriptEpochRef: useRef(0),
      setLoadingEarlier,
      setRead: (next) => {
        published(next)
        setRead(next)
      },
      setHasMore
    })
    return { load, read, liveTailRef }
  })
  return { hook, published }
}

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true]
])(
  'terminal Find reads advancing pages and publishes one suffix (paired=%s, live burst=%s)',
  async (paired, burst) => {
    for (const [depth, pageCount] of [
      [2400, 6],
      [24000, 60]
    ] as const) {
      const { hook, published } = mountTerminal(depth, paired)
      let expectedCursor: number = depth
      let reads = 0
      let connectingReads = 0
      let returned = 0
      wireTerminalReader(async (cursor, limit) => {
        expect(limit).toBe(400)
        if (burst && cursor === depth + 301) {
          connectingReads++
          const next = cursor - limit
          return {
            messages: Array.from({ length: limit }, (_, index) => terminalMessage(next + index)),
            hasMore: true,
            beforeOffset: next
          }
        }
        expect(cursor).toBe(expectedCursor)
        reads++
        if (reads === 1) {
          // A burst of 301 appends evicts the initial overlap and the first new message.
          hook.result.current.liveTailRef.current.list = burst
            ? Array.from({ length: 300 }, (_, index) => terminalMessage(depth + 301 + index))
            : [terminalMessage(depth + 299), terminalMessage(depth + 300)]
        }
        const next = Math.max(0, cursor - limit)
        const messages = Array.from({ length: cursor - next }, (_, index) =>
          terminalMessage(next + index)
        )
        expectedCursor = next
        returned += messages.length
        return { messages, hasMore: next > 0, beforeOffset: next }
      })
      await act(async () => {
        expect(
          await hook.result.current.load({
            entryId: 'message-0',
            signal: new AbortController().signal
          })
        ).toBe('applied')
      })
      expect(reads).toBe(pageCount)
      expect(connectingReads).toBe(burst ? 1 : 0)
      expect(returned).toBe(depth)
      expect(published).toHaveBeenCalledTimes(1)
      const { read, liveTailRef } = hook.result.current
      if (read.phase !== 'ready') {
        throw new Error('Transcript unavailable')
      }
      expect(read.messages.map((row) => row.transcriptOrder)).toEqual(
        Array.from({ length: depth + (burst ? 601 : 300) }, (_, index) => index)
      )
      expect(liveTailRef.current.list.at(-1)?.transcriptOrder).toBe(depth + (burst ? 600 : 300))
      hook.unmount()
    }
  }
)

it('publishes no history when catch-up cannot prove the held row still joins the live tail', async () => {
  const { hook, published } = mountTerminal(400, false)
  wireTerminalReader(async (cursor) => {
    if (cursor === 400) {
      hook.result.current.liveTailRef.current.list = Array.from({ length: 300 }, (_, index) =>
        terminalMessage(701 + index)
      )
      return { messages: [terminalMessage(0)], hasMore: false }
    }
    expect(cursor).toBe(701)
    // The replacement at the same position has a different identity.
    return {
      messages: [
        terminalMessage(698),
        { ...terminalMessage(699), id: 'replacement' },
        terminalMessage(700)
      ],
      hasMore: false
    }
  })
  await act(async () => {
    expect(
      await hook.result.current.load({ entryId: 'message-0', signal: new AbortController().signal })
    ).toBe('failed')
  })
  expect(published).not.toHaveBeenCalled()
  hook.unmount()
})

function structuredMessage(sequence: number): AgentJournalRenderItem {
  return {
    itemId: `item-${sequence}`,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'A reply' }] }
  }
}

function structuredPage(from: number, through: number): AgentSessionHistoryPage {
  return {
    sessionId: 'session',
    epoch: 'epoch',
    direction: 'before',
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
    hasNewer: true
  }
}

function structuredOwner(depth: number) {
  let state: StructuredAgentSessionState = {
    ...EMPTY_STRUCTURED_AGENT_SESSION,
    epoch: 'epoch',
    cursor: { epoch: 'epoch', sequence: depth + 300 },
    items: structuredPage(depth + 1, depth + 300).items,
    hasOlder: true
  }
  const apply = vi.fn((action: StructuredAgentSessionAction) => {
    state = reduceStructuredAgentSession(state, action)
  })
  return {
    apply,
    getState: () => state,
    append: () => {
      state = { ...state, items: [...state.items, structuredMessage(depth + 301)] }
    }
  }
}

it('structured Find pages through N and 10N rows with one publication and preserves the live suffix', async () => {
  for (const [depth, pageCount] of [
    [2400, 12],
    [24000, 120]
  ] as const) {
    const owner = structuredOwner(depth)
    let expectedCursor: number = depth + 1
    let reads = 0
    let returned = 0
    callStructured.mockImplementation(async (_target, method, request) => {
      expect(method).toBe('agentSession.history')
      expect(request.direction).toBe('before')
      expect(request.cursor).toEqual({ epoch: 'epoch', sequence: expectedCursor })
      expect(request.limit).toBe(200)
      if (reads++ === 1) {
        owner.append()
      }
      const from = Math.max(1, expectedCursor - request.limit)
      const page = structuredPage(from, expectedCursor - 1)
      returned += page.items.length
      expectedCursor = from
      return { ok: true, page }
    })
    expect(
      await readStructuredAgentSessionOlderPage({
        ...owner,
        target: { kind: 'local' },
        sessionId: 'session',
        shouldStop: () => false,
        find: { entryId: 'item-1', signal: new AbortController().signal }
      })
    ).toBe('applied')
    expect(reads).toBe(pageCount)
    expect(returned).toBe(depth)
    expect(owner.apply).toHaveBeenCalledTimes(1)
    expect(owner.getState().items.map((item) => item.sequence)).toEqual(
      Array.from({ length: depth + 301 }, (_, index) => index + 1)
    )
  }
})

it('terminal Find reaches older history when returning to the tail has evicted its base', async () => {
  const { hook, published } = mountTerminal(400, false, true)
  wireTerminalReader(async (cursor) => {
    expect(cursor).toBe(400)
    return {
      messages: Array.from({ length: 400 }, (_, index) => terminalMessage(index)),
      hasMore: false,
      beforeOffset: 0
    }
  })
  await act(async () => {
    expect(
      await hook.result.current.load({
        entryId: 'message-0',
        signal: new AbortController().signal
      })
    ).toBe('applied')
  })
  expect(published).toHaveBeenCalledTimes(1)
  expect(hook.result.current.read).toMatchObject({
    messages: expect.arrayContaining([expect.objectContaining({ id: 'message-0' })])
  })
  expect(hook.result.current.liveTailRef.current.list[0]?.id).toBe('message-400')
})

it.each([false, true])(
  'terminal Find discards late pages when canceled (paired=%s)',
  async (paired) => {
    const { hook, published } = mountTerminal(2000, paired)
    const abort = new AbortController()
    const late = Promise.withResolvers<NativeChatReadSessionResult>()
    const read = vi.fn(() => late.promise)
    wireTerminalReader(read)
    await act(async () => {
      const pending = hook.result.current.load({ entryId: 'message-0', signal: abort.signal })
      abort.abort()
      late.resolve({ messages: [terminalMessage(1999)], hasMore: true, beforeOffset: 1999 })
      expect(await pending).toBe('superseded')
    })
    expect(read).toHaveBeenCalledTimes(1)
    expect(published).not.toHaveBeenCalled()
  }
)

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
    find: { entryId: 'item-1', signal: abort.signal }
  })
  abort.abort()
  late.resolve({ ok: true, page: structuredPage(1801, 2000) })
  expect(await pending).toBe('superseded')
  expect(callStructured).toHaveBeenCalledTimes(1)
  expect(owner.apply).not.toHaveBeenCalled()
})
