// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatSubscriptionFrame } from '../../../../../../../preload/api/native-chat/native-chat-api'
import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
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
