// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { NativeChatSubscriptionFrame } from '../../../../../../../preload/api/native-chat/native-chat-api'
import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../../../pane/ownership/native-chat-view-memory'
import { NATIVE_CHAT_INITIAL_LIMIT } from '../../../viewport/history/native-chat-pagination'
import { useNativeChatLiveSession } from './use-native-chat-live-session'

const TAB = { tabId: 'bridge-tab', worktreeId: 'wt-1' }

afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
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

it('remembers an expanded bridge window across unmount and clears it on trimHistory', async () => {
  const prevTabs = useAppStore.getState().unifiedTabsByWorktree
  useAppStore.setState({
    unifiedTabsByWorktree: {
      ...prevTabs,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: view-memory live-tab check only inspects entry.id.
      [TAB.worktreeId]: [{ id: TAB.tabId } as never]
    }
  })
  const readLimits: number[] = []
  let publish: (frame: NativeChatSubscriptionFrame) => void = () => {}
  vi.stubGlobal('api', {
    nativeChat: {
      readSession: (_agent: string, _sessionId: string, limit: number) => {
        readLimits.push(limit)
        return Promise.resolve({
          messages: [row('user-1', 'earlier', 1), row('reply-2', 'latest', 2)]
        })
      },
      subscribe: (_args: unknown, onFrame: (frame: NativeChatSubscriptionFrame) => void) => {
        publish = onFrame
        return () => {}
      }
    }
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <NativeChatViewTabContext value={TAB}>{children}</NativeChatViewTabContext>
  )

  try {
    const first = renderHook(
      () =>
        useNativeChatLiveSession({
          paneKey: 'tab:leaf',
          agent: 'claude',
          sessionId: 'bridge-session'
        }),
      { wrapper }
    )
    expect(readLimits).toEqual([NATIVE_CHAT_INITIAL_LIMIT])

    act(() =>
      publish({
        type: 'snapshot',
        messages: [row('user-2', 'latest', 2)],
        hasMore: true
      })
    )
    await act(async () => {
      await first.result.current.loadEarlier()
    })
    const expandedLimit = readLimits.at(-1)!
    expect(expandedLimit).toBeGreaterThan(NATIVE_CHAT_INITIAL_LIMIT)

    first.unmount()

    // Remount seeds its first read with the saved window.
    readLimits.length = 0
    const second = renderHook(
      () =>
        useNativeChatLiveSession({
          paneKey: 'tab:leaf',
          agent: 'claude',
          sessionId: 'bridge-session'
        }),
      { wrapper }
    )
    expect(readLimits).toEqual([expandedLimit])

    // trimHistory resets to initial limit and clears the saved window.
    act(() => {
      second.result.current.trimHistory?.()
    })
    second.unmount()

    readLimits.length = 0
    const third = renderHook(
      () =>
        useNativeChatLiveSession({
          paneKey: 'tab:leaf',
          agent: 'claude',
          sessionId: 'bridge-session'
        }),
      { wrapper }
    )
    expect(readLimits).toEqual([NATIVE_CHAT_INITIAL_LIMIT])
    third.unmount()
  } finally {
    useAppStore.setState({ unifiedTabsByWorktree: prevTabs })
  }
})
