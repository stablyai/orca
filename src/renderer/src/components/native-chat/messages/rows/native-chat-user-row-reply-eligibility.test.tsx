// @vitest-environment happy-dom
// Reply is offered from a user row's hover bar and its right-click menu alike, and only once the row
// is delivered: a sending or not-sent row's id goes away when it settles.
import { cleanup, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import { readNativeChatContextMenuTarget } from '../../pane/actions/native-chat-context-menu-target'
import type { NativeChatDeliveryNotice } from './NativeChatMessageRow'
import { NativeChatUserMessageRow } from './NativeChatUserMessageRow'

afterEach(() => cleanup())

const message = (id: string): NativeChatMessage => ({
  id,
  role: 'user',
  blocks: [{ type: 'text', text: 'Why that order?' }],
  timestamp: 1,
  source: 'transcript'
})

function row(id: string, deliveryNotice?: NativeChatDeliveryNotice) {
  const content = deriveNativeChatRowContent(message(id).blocks)
  return (
    <NativeChatUserMessageRow
      message={message(id)}
      markdown="Why that order?"
      prose={content.prose}
      rowRef={createRef()}
      onRefolded={() => {}}
      {...(deliveryNotice ? { deliveryNotice } : {})}
    />
  )
}

/** Whether the hover bar shows Reply, and whether the right-click menu on the row offers it. */
function offers(container: HTMLElement) {
  const words = container.querySelector('[data-native-chat-message-id]') ?? container
  const menu = readNativeChatContextMenuTarget(words, {
    root: null,
    composer: null,
    messageList: { messageCopyText: () => 'Why that order?' },
    linkContext: null
  })
  return {
    hover: container.querySelector('[data-native-chat-reply-action]') !== null,
    menu: menu.replyTo !== null
  }
}

it('a pending terminal row offers no Reply anywhere, and both offer it once it settles as delivered', () => {
  const view = render(row('pending:1', { sending: true }), { wrapper: TooltipProvider })
  expect(offers(view.container)).toEqual({ hover: false, menu: false })
  // Settled: the transcript's own message, with its own id.
  view.rerender(row('m-1'))
  expect(offers(view.container)).toEqual({ hover: true, menu: true })
  expect(
    readNativeChatContextMenuTarget(view.container.querySelector('[data-native-chat-message-id]'), {
      root: null,
      composer: null,
      messageList: { messageCopyText: () => 'Why that order?' },
      linkContext: null
    }).replyTo?.source.messageId
  ).toBe('m-1')
})

it('a row shown as not sent offers no Reply anywhere', () => {
  const view = render(row('pending:2', { text: 'Message not sent', onEdit: () => {} }), {
    wrapper: TooltipProvider
  })
  expect(offers(view.container)).toEqual({ hover: false, menu: false })
})

it('a delivered row offers Reply from both', () => {
  const view = render(row('m-3'), { wrapper: TooltipProvider })
  expect(offers(view.container)).toEqual({ hover: true, menu: true })
})
