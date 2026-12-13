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
