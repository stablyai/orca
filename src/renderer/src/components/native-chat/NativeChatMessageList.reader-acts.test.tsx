// @vitest-environment happy-dom

import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatMessageList } from './NativeChatMessageList'
import type { NativeChatLiveSession } from './session/terminal/read/native-chat-live-session-contract'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type * as NewRowsMarker from './viewport/new-rows/native-chat-new-rows-marker'

// Why: the New divider keeps a returning reader's place only if the list tells it the reader acted;
// these checks hold the list's own wiring, which the divider's tests cannot see.
const spy = vi.hoisted(() => ({ readerActed: vi.fn() }))
vi.mock('./viewport/new-rows/native-chat-new-rows-marker', async (importOriginal) => {
  const actual = await importOriginal<typeof NewRowsMarker>()
  return {
    ...actual,
    useNativeChatNewRowsMarker: (
      ...args: Parameters<typeof actual.useNativeChatNewRowsMarker>
    ) => ({
      ...actual.useNativeChatNewRowsMarker(...args),
      readerActed: spy.readerActed
    })
  }
})
vi.mock('@/lib/window-activity/use-window-active', () => ({
  useWindowActive: (enabled: boolean) => enabled
}))

afterEach(() => {
  cleanup()
  spy.readerActed.mockReset()
})

const reply: NativeChatMessage = {
  id: 'reply',
  role: 'assistant',
  source: 'transcript',
  timestamp: 1,
  blocks: [{ type: 'text', text: 'Here is the chart.' }]
}

function renderList(): HTMLElement {
  const session: NativeChatLiveSession = {
    messages: [reply],
    agent: 'claude',
    sessionId: 's1',
    status: 'ready',
    readPhase: 'ready',
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied'
  }
  render(
    <TooltipProvider>
      <NativeChatMessageList session={session} isWorking={false} expandSignal={false} />
    </TooltipProvider>
  )
  // Rows need layout to draw; the transcript's window is content inside the scroller all the same.
  const content = document.querySelector<HTMLElement>('[data-native-chat-window]')
  if (!content) {
    throw new Error('the transcript has no content window')
  }
  return content
}

it('tells the New divider when the reader presses on the conversation', () => {
  fireEvent.pointerDown(renderList())
  expect(spy.readerActed).toHaveBeenCalledOnce()
})

it("tells the New divider when focus enters a visual's frame in the conversation", () => {
  const content = renderList()
  const frame = document.createElement('iframe')
  content.append(frame)
  fireEvent.focusIn(frame)
  expect(spy.readerActed).toHaveBeenCalledOnce()
})
