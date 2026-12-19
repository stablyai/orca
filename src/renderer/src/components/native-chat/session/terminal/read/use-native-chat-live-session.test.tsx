// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatSubscriptionFrame } from '../../../../../../../preload/api/native-chat/native-chat-api'
import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import { boundJournalKeyComponent } from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionHostStatusBody } from '../../../../../../../shared/agent-session/view/agent-session-host-status-rows'
import { useNativeChatLiveSession } from './use-native-chat-live-session'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const row = (id: string, text: string, offset: number): NativeChatMessage => ({
  id,
  role: id.startsWith('user') ? 'user' : 'assistant',
  blocks: [{ type: 'text', text }],
  timestamp: offset,
  source: 'transcript',
  transcriptOffset: offset
})

const oversizedPlaceholder = (id: string, offset: number): NativeChatMessage => ({
  id,
  role: 'system',
  blocks: [
    {
      type: 'text',
      text: 'This part of the chat was too large to show.',
      presentation: 'history-item-too-large'
    }
  ],
  timestamp: offset,
  source: 'transcript',
  transcriptOffset: offset
})

const inPlaceOversized = (
  id: string,
  role: NativeChatMessage['role'],
  offset: number
): NativeChatMessage => {
  const { text, presentation } = agentSessionHostStatusBody('history-item-too-large')
  return {
    id: boundJournalKeyComponent(id),
    role,
    blocks: [{ type: 'text', text, presentation }],
    timestamp: offset,
    source: 'transcript',
    transcriptOffset: offset
  }
}

function stubStream(): (frame: NativeChatSubscriptionFrame) => void {
  let publish: (frame: NativeChatSubscriptionFrame) => void = () => {}
  vi.stubGlobal('api', {
    nativeChat: {
      readSession: () => new Promise(() => {}),
      subscribe: (_args: unknown, onFrame: (frame: NativeChatSubscriptionFrame) => void) => {
        publish = onFrame
        return () => {}
      }
    }
  })
  return (frame) => publish(frame)
}

it('rewrites an updated row in place until a replacement starts a new transcript', async () => {
  let publish: (frame: NativeChatSubscriptionFrame) => void = () => {}
  const question = row('user-2', 'question', 2)
  vi.stubGlobal('api', {
    nativeChat: {
      // Only the older-history reread answers, with the reply as it stood before it streamed on.
      readSession: (_agent: string, _sessionId: string, limit: number) =>
        limit > 300
          ? Promise.resolve({
              messages: [row('user-1', 'earlier', 1), question, row('reply', 're', 3)]
            })
          : new Promise(() => {}),
      subscribe: (_args: unknown, onFrame: (frame: NativeChatSubscriptionFrame) => void) => {
        publish = onFrame
        return () => {}
      }
    }
  })
  const { result } = renderHook(() =>
    useNativeChatLiveSession({ paneKey: 'tab:leaf', agent: 'opencode', sessionId: 'session' })
  )
  const shown = (): string[] =>
    result.current.messages.map((message) =>
      message.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
    )

  act(() =>
    publish({ type: 'snapshot', messages: [question, row('reply', 're', 3)], hasMore: true })
  )
  const opened = result.current
  expect(shown()).toEqual(['question', 're'])

  act(() => publish({ type: 'updated', messages: [row('reply', 'reply so far', 3)] }))
  expect(shown()).toEqual(['question', 'reply so far'])
  expect(result.current.messages[0]).toBe(opened.messages[0])
  expect(result.current).toMatchObject({
    transcriptIdentity: opened.transcriptIdentity,
    olderHistoryGeneration: opened.olderHistoryGeneration,
    hasMore: true
  })

  await act(async () => {
    await result.current.loadEarlier()
  })
  act(() => publish({ type: 'appended', messages: [row('user-4', 'next', 4)] }))
  expect(shown()).toEqual(['earlier', 'question', 'reply so far', 'next'])

  act(() =>
    publish({
      type: 'replacement',
      messages: [question, row('reply', 'rewound', 3)],
      hasMore: false
    })
  )
  expect(shown()).toEqual(['question', 'rewound'])
  expect(result.current.transcriptIdentity).not.toBe(opened.transcriptIdentity)
})

it('fills a held oversized system placeholder when an updated row fits again', () => {
  const publish = stubStream()
  const { result } = renderHook(() =>
    useNativeChatLiveSession({ paneKey: 'tab:leaf', agent: 'opencode', sessionId: 'session' })
  )

  act(() =>
    publish({ type: 'snapshot', messages: [oversizedPlaceholder('reply', 3)], hasMore: false })
  )
  expect(result.current.messages).toMatchObject([{ id: 'reply', role: 'system' }])

  act(() => publish({ type: 'updated', messages: [row('reply', 'reply that fits', 3)] }))
  expect(result.current.messages).toMatchObject([
    { id: 'reply', role: 'assistant', blocks: [{ type: 'text', text: 'reply that fits' }] }
  ])
})

it('applies an in-place oversized update to a fitting OpenCode row with a long id', () => {
  const publish = stubStream()
  const { result } = renderHook(() =>
    useNativeChatLiveSession({ paneKey: 'tab:leaf', agent: 'opencode', sessionId: 'session' })
  )
  const longId = `opencode-${'m'.repeat(1_500)}`
  const initial = row(longId, 'short', 7)
  const { text, presentation } = agentSessionHostStatusBody('history-item-too-large')
  const oversized: NativeChatMessage = {
    id: boundJournalKeyComponent(longId),
    role: initial.role,
    blocks: [{ type: 'text', text, presentation }],
    timestamp: initial.timestamp,
    source: initial.source,
    transcriptOffset: initial.transcriptOffset
  }

  act(() => publish({ type: 'snapshot', messages: [initial], hasMore: false }))
  expect(result.current.messages).toEqual([initial])

  act(() => publish({ type: 'updated', messages: [oversized] }))
  expect(result.current.messages).toMatchObject([
    {
      id: longId,
      role: 'assistant',
      blocks: [{ type: 'text', presentation: 'history-item-too-large' }]
    }
  ])
  expect(JSON.stringify(result.current.messages)).not.toContain('short')

  const shrunk = { ...initial, blocks: [{ type: 'text' as const, text: 'fits again' }] }
  act(() => publish({ type: 'updated', messages: [shrunk] }))
  expect(result.current.messages).toEqual([shrunk])
})

it('replaces an oversized bounded placeholder when the long-id row fits again', () => {
  const publish = stubStream()
  const { result } = renderHook(() =>
    useNativeChatLiveSession({ paneKey: 'tab:leaf', agent: 'opencode', sessionId: 'session' })
  )
  const longId = `opencode-${'m'.repeat(1_500)}`
  const boundedId = boundJournalKeyComponent(longId)

  act(() =>
    publish({
      type: 'snapshot',
      messages: [oversizedPlaceholder(boundedId, 7)],
      hasMore: false
    })
  )
  expect(result.current.messages).toMatchObject([{ id: boundedId, role: 'system' }])

  act(() => publish({ type: 'updated', messages: [inPlaceOversized(longId, 'assistant', 7)] }))
  expect(result.current.messages).toMatchObject([
    {
      id: boundedId,
      role: 'assistant',
      blocks: [{ type: 'text', presentation: 'history-item-too-large' }]
    }
  ])

  const restored = row(longId, 'restored reply', 7)
  act(() => publish({ type: 'updated', messages: [restored] }))
  expect(result.current.messages).toEqual([restored])
})

it('replaces a fitting long-id update when the row grows oversized again', () => {
  const publish = stubStream()
  const { result } = renderHook(() =>
    useNativeChatLiveSession({ paneKey: 'tab:leaf', agent: 'opencode', sessionId: 'session' })
  )
  const longId = `opencode-${'m'.repeat(1_500)}`
  const boundedId = boundJournalKeyComponent(longId)

  act(() =>
    publish({
      type: 'snapshot',
      messages: [oversizedPlaceholder(boundedId, 7)],
      hasMore: false
    })
  )
  const fitting = row(longId, 'stale fitting text', 7)
  act(() => publish({ type: 'updated', messages: [fitting] }))
  expect(result.current.messages).toEqual([fitting])

  const oversized = inPlaceOversized(longId, 'assistant', 7)
  act(() => publish({ type: 'updated', messages: [oversized] }))
  expect(result.current.messages).toMatchObject([
    {
      id: boundedId,
      role: 'assistant',
      blocks: [{ type: 'text', presentation: 'history-item-too-large' }]
    }
  ])
  expect(result.current.messages).toHaveLength(1)
  expect(JSON.stringify(result.current.messages)).not.toContain('stale fitting')
})

it('keeps reasoning and assistant siblings separate while replacing a bounded alias', () => {
  const publish = stubStream()
  const { result } = renderHook(() =>
    useNativeChatLiveSession({ paneKey: 'tab:leaf', agent: 'opencode', sessionId: 'session' })
  )
  const longId = `opencode-${'m'.repeat(1_500)}`
  const boundedId = boundJournalKeyComponent(longId)
  const reasoning: NativeChatMessage = {
    id: `${longId}:reasoning`,
    role: 'reasoning',
    blocks: [{ type: 'text', text: 'thought' }],
    timestamp: 7,
    source: 'transcript',
    transcriptOffset: 7
  }

  act(() =>
    publish({
      type: 'snapshot',
      messages: [oversizedPlaceholder(boundedId, 7)],
      hasMore: false
    })
  )
  act(() => publish({ type: 'updated', messages: [reasoning, row(longId, 'answer', 7)] }))
  expect(result.current.messages.map(({ id, role }) => ({ id, role }))).toEqual([
    { id: `${longId}:reasoning`, role: 'reasoning' },
    { id: longId, role: 'assistant' }
  ])

  act(() => publish({ type: 'updated', messages: [inPlaceOversized(longId, 'assistant', 7)] }))
  expect(result.current.messages.map(({ id, role }) => ({ id, role }))).toEqual([
    { id: `${longId}:reasoning`, role: 'reasoning' },
    { id: boundedId, role: 'assistant' }
  ])
  expect(result.current.messages[0]?.blocks).toEqual([{ type: 'text', text: 'thought' }])
  expect(result.current.messages[1]?.blocks).toMatchObject([
    { type: 'text', presentation: 'history-item-too-large' }
  ])
  expect(JSON.stringify(result.current.messages)).not.toContain('answer')
})

it('expands a collapsed oversized placeholder when an updated split row fits again', () => {
  const publish = stubStream()
  const { result } = renderHook(() =>
    useNativeChatLiveSession({ paneKey: 'tab:leaf', agent: 'opencode', sessionId: 'session' })
  )

  act(() =>
    publish({ type: 'snapshot', messages: [oversizedPlaceholder('msg', 7)], hasMore: false })
  )
  expect(result.current.messages).toMatchObject([{ id: 'msg', role: 'system' }])

  const reasoning: NativeChatMessage = {
    id: 'msg:reasoning',
    role: 'reasoning',
    blocks: [{ type: 'text', text: 'thought' }],
    timestamp: 7,
    source: 'transcript',
    transcriptOffset: 7
  }
  act(() => publish({ type: 'updated', messages: [reasoning, row('msg', 'answer', 7)] }))
  expect(result.current.messages.map(({ id, role }) => ({ id, role }))).toEqual([
    { id: 'msg:reasoning', role: 'reasoning' },
    { id: 'msg', role: 'assistant' }
  ])
  expect(
    result.current.messages.flatMap((message) =>
      message.blocks.map((block) => (block.type === 'text' ? block.text : ''))
    )
  ).toEqual(['thought', 'answer'])
})
