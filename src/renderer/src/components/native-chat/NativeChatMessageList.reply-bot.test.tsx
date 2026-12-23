// @vitest-environment happy-dom

import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeChatMessageList } from './NativeChatMessageList'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatLiveSession } from './session/terminal/read/native-chat-live-session-contract'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { registerNativeChatComposerDestination } from './composer/focus/native-chat-composer-destination'
import type { NativeChatComposerHandle } from './composer/native-chat-composer-types'
import {
  readNativeChatReplyTarget,
  resetNativeChatReplyTargetsForTests
} from './composer/reply/native-chat-reply-target'

vi.mock('@/lib/window-activity/use-window-active', () => ({
  useWindowActive: (enabled: boolean) => enabled
}))

afterEach(() => {
  cleanup()
  resetNativeChatReplyTargetsForTests()
  vi.restoreAllMocks()
})

const SCOPE = 'agent-session:reply-bot'
const SAGE = { botId: 'bot-sage', botName: 'Sage' }

function message(id: string, role: NativeChatMessage['role'], text: string): NativeChatMessage {
  return { id, role, source: 'transcript', timestamp: 1, blocks: [{ type: 'text', text }] }
}

it("names this chat's bot on an inline Reply to its agent rows", () => {
  // A tall pane, so the transcript window draws its rows.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 800, 600)
  )
  const root = document.createElement('div')
  root.setAttribute('data-native-chat-root', 'true')
  const box = document.createElement('div')
  root.append(box)
  document.body.append(root)
  const composer: NativeChatComposerHandle = {
    insertAgentReferences: () => false,
    focus: () => true,
    insertTypedText: () => false,
    acceptsText: () => true,
    appendText: () => {},
    handlePasteEvent: () => {},
    pasteFromClipboard: () => {},
    contains: () => false
  }
  const unregister = registerNativeChatComposerDestination(box, { current: composer }, true, SCOPE)
  try {
    const session: NativeChatLiveSession = {
      messages: [message('user-1', 'user', 'Hi.'), message('assistant-1', 'assistant', 'Done.')],
      agent: 'claude',
      sessionId: 's1',
      status: 'ready',
      readPhase: 'ready',
      hasMore: false,
      loadingEarlier: false,
      olderHistoryGeneration: 0,
      loadEarlier: async () => 'applied'
    }
    const { container } = render(
      <TooltipProvider>
        <NativeChatMessageList
          session={session}
          isWorking={false}
          expandSignal={false}
          replyBot={SAGE}
        />
      </TooltipProvider>,
      { container: root }
    )
    const reply = container.querySelector('[data-native-chat-reply-action]')
    expect(reply).not.toBeNull()
    fireEvent.click(reply!)
    // Inline Reply carries the Home bot, as right-click Reply does — not the Claude fallback.
    expect(readNativeChatReplyTarget(SCOPE)).toMatchObject({
      agentLabel: 'Sage',
      groupBotId: 'bot-sage',
      messageId: 'assistant-1'
    })
  } finally {
    unregister()
    root.remove()
  }
})
