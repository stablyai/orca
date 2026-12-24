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

// Codex pages by row cursor; OpenCode rows carry none, so its older history rereads from the end.
function openChat(agent: 'codex' | 'opencode', openedWith: number) {
  const transcript: NativeChatMessage[] = []
  let publish: (frame: NativeChatSubscriptionFrame) => void = () => {}
  const write = (count: number): NativeChatMessage[] => {
    const rows = Array.from({ length: count }, (_, index): NativeChatMessage => {
      const position = transcript.length + index
      return {
        id: `row-${position}`,
        role: position % 2 === 0 ? 'user' : 'assistant',
        blocks: [{ type: 'text', text: `message ${position}` }],
        timestamp: position,
        source: 'transcript',
        ...(agent === 'codex' ? { transcriptOrder: position } : {})
      }
    })
    transcript.push(...rows)
    return rows
  }
  write(openedWith)
  vi.stubGlobal('api', {
    nativeChat: {
      readSession: async (
        _agent: string,
        _sessionId: string,
        limit: number,
        _path?: string,
        options?: { beforeOffset?: number }
      ) => {
        const end = options?.beforeOffset ?? transcript.length
        const start = Math.max(0, end - limit)
        return { messages: transcript.slice(start, end), hasMore: start > 0 }
      },
      subscribe: (_args: unknown, onFrame: (frame: NativeChatSubscriptionFrame) => void) => {
        publish = onFrame
        return () => {}
      }
    }
  })
  const { result } = renderHook(() =>
    useNativeChatLiveSession({ paneKey: 'tab:leaf', agent, sessionId: 'session' })
  )
  act(() =>
    publish({
      type: 'snapshot',
      messages: transcript.slice(-300),
      hasMore: transcript.length > 300
    })
  )
  return {
    session: () => result.current,
    grow: (count: number) => {
      for (let written = 0; written < count; written += 40) {
        act(() => publish({ type: 'appended', messages: write(Math.min(40, count - written)) }))
      }
    },
    shown: () => result.current.messages.map((message) => Number(message.id.slice(4)))
  }
}

const range = (start: number, end: number): number[] =>
  Array.from({ length: end - start }, (_, index) => start + index)

it.each([
  { agent: 'codex', openedWith: 20 },
  { agent: 'codex', openedWith: 420 },
  { agent: 'opencode', openedWith: 20 },
  { agent: 'opencode', openedWith: 420 }
] as const)(
  'keeps every turn reachable while an open $agent chat of $openedWith rows outgrows its window',
  async ({ agent, openedWith }) => {
    const chat = openChat(agent, openedWith)
    const total = openedWith + 1000

    chat.grow(1000)
    const following = chat.shown()
    expect(following).toEqual(range(following[0]!, total))
    expect(following.length).toBeLessThanOrEqual(600)

    // A scrolled-up reader keeps the rows under them while the agent writes on.
    const release = chat.session().retainHistory!()
    chat.grow(1000)
    expect(chat.shown()).toEqual(range(following[0]!, total + 1000))

    let pages = 0
    while (chat.session().hasMore && pages < 20) {
      const oldest = chat.shown()[0]!
      await act(async () => {
        await chat.session().loadEarlier()
      })
      expect(chat.shown()[0]).toBeLessThan(oldest)
      pages += 1
    }
    expect(chat.shown()).toEqual(range(0, total + 1000))

    release()
    act(() => chat.session().trimHistory!())
    expect(chat.shown()).toEqual(range(total + 700, total + 1000))
    expect(chat.session().hasMore).toBe(true)
  }
)
