// @vitest-environment happy-dom

import { Activity, createRef, useImperativeHandle } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatMessageSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatReplyBot } from '../../composer/reply/native-chat-reply-context'
import {
  useNativeChatMessageListHandle,
  useNativeChatRevealLatest,
  type NativeChatMessageListHandle
} from './use-native-chat-reveal-latest'

afterEach(cleanup)

it('reveals a send accepted while the chat is hidden once it is shown', () => {
  const revealLatest = vi.fn<(readerWasAtEnd?: boolean) => void>()
  let captureReveal = (): (() => void) => () => {}

  function MessageList({ ref }: { ref: React.Ref<NativeChatMessageListHandle> }): null {
    useImperativeHandle(ref, () => ({
      revealLatest,
      readerAtEnd: () => false,
      revealFindMatch: () => {},
      revealFindRow: () => {},
      messageCopyText: () => null
    }))
    return null
  }
  function Pane(): React.JSX.Element {
    const { messageListRef, captureRevealLatest } = useNativeChatRevealLatest()
    captureReveal = captureRevealLatest
    return <MessageList ref={messageListRef} />
  }
  const app = (visible: boolean): React.JSX.Element => (
    <Activity mode={visible ? 'visible' : 'hidden'}>
      <Pane />
    </Activity>
  )

  const { rerender } = render(app(true))
  // Read at the press while shown; the host accepts the send after the chat is hidden.
  const reveal = captureReveal()
  rerender(app(false))
  act(() => reveal())
  expect(revealLatest).not.toHaveBeenCalled()

  rerender(app(true))
  expect(revealLatest.mock.calls).toEqual([[false]])

  rerender(app(false))
  rerender(app(true))
  expect(revealLatest).toHaveBeenCalledTimes(1)
})

const answered: NativeChatMessage = {
  id: 'assistant-1',
  role: 'assistant',
  source: 'transcript',
  timestamp: null,
  blocks: [{ type: 'text', text: 'Done.' }]
}
const automationResult: NativeChatMessage = {
  ...answered,
  id: 'automation-1',
  role: 'system',
  blocks: [
    {
      type: 'text',
      text: 'Weekly digest',
      automationResult: {
        automationId: 'automation-a',
        automationName: 'Weekly digest',
        // The name the bot had when the result arrived; it has since been renamed to Nova.
        botName: 'Sage',
        runId: 'run-1',
        trigger: 'schedule',
        outcome: 'finished',
        result: 'Digest ready.',
        at: 1
      }
    }
  ]
}
const asked: NativeChatMessage = { ...answered, id: 'user-1', role: 'user' }
const slotOf = (message: NativeChatMessage): NativeChatMessageSlot => ({
  kind: 'message',
  message,
  turnKey: undefined,
  activeTurnIsWorking: false,
  trailingRun: false,
  receipt: undefined,
  status: undefined,
  folded: false,
  drawsMessage: true,
  turnFolds: false,
  turnDiff: undefined,
  estimatedHeight: 24
})
function HandleList({
  ref,
  replyBot
}: {
  ref: React.Ref<NativeChatMessageListHandle>
  replyBot: NativeChatReplyBot | null
}): null {
  useNativeChatMessageListHandle(ref, {
    readerAtEnd: () => true,
    navigation: { beginNavigation: () => {}, revealItem: () => {} },
    scrollToBottom: () => {},
    onSent: () => {},
    revealFindMatch: () => {},
    slots: [slotOf(answered), slotOf(automationResult), slotOf(asked)],
    replyBot
  })
  return null
}

it("names this chat's bot on a Reply to its agent rows, and the recorded name on an automation result", () => {
  const handle = createRef<NativeChatMessageListHandle>()
  // Sage is now Nova: a plain answer quotes Nova, an automation result still quotes Sage — the
  // name its note recorded, as the result row's inline Reply does.
  const NOVA: NativeChatReplyBot = { botId: 'bot-sage', botName: 'Nova' }
  const { rerender } = render(<HandleList ref={handle} replyBot={NOVA} />)
  expect(handle.current?.messageReplyBot?.('assistant-1')).toEqual(NOVA)
  expect(handle.current?.messageReplyBot?.('automation-1')).toEqual({
    botId: 'bot-sage',
    botName: 'Sage'
  })
  expect(handle.current?.messageReplyBot?.('user-1')).toBeNull()
  expect(handle.current?.messageReplyBot?.('missing')).toBeNull()

  rerender(<HandleList ref={handle} replyBot={null} />)
  expect(handle.current?.messageReplyBot?.('assistant-1')).toBeNull()
  // Before the bot catalog resolves the chat's bot, an automation result still quotes the
  // name its note recorded — as its row's inline Reply does — with no bot id to address.
  expect(handle.current?.messageReplyBot?.('automation-1')).toEqual({ botName: 'Sage' })
})
