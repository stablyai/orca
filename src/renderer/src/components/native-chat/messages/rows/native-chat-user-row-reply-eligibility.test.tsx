// @vitest-environment happy-dom
// Reply is offered from a user row's hover bar and its right-click menu alike, and only on the
// transcript's own message: a pending send's, launch prompt's or held first message's id goes away
// when it settles, with or without a delivery notice, and so does a sending or not-sent row's.
import { cleanup, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { ConnectorMessageAsker } from '../../../../../../shared/connector-message-asker'
import {
  connectorAskerPrompt,
  connectorMessageShown
} from '../../../../../../shared/connector-asker-prompt'
import {
  pendingSendsAsMessages,
  type NativeChatPendingSend
} from '../../../../../../shared/native-chat/transcript/pending-sends/native-chat-pending-sends'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import { readNativeChatContextMenuTarget } from '../../pane/actions/native-chat-context-menu-target'
import { launchPromptAsMessage } from '../../session/terminal/delivery/native-chat-pending'
import { pendingNativeChatHeldMessage } from '../../../worktree-creation/pending-native-chat-held-message'
import type { NativeChatDeliveryNotice } from './NativeChatMessageRow'
import { NativeChatUserMessageRow } from './NativeChatUserMessageRow'

afterEach(() => cleanup())

const WORDS = 'Why that order?'

/** The transcript's own row for the words, once the agent has them. */
const delivered = (id: string): NativeChatMessage => ({
  id,
  role: 'user',
  blocks: [{ type: 'text', text: WORDS }],
  timestamp: 2,
  source: 'transcript'
})

function row(message: NativeChatMessage, deliveryNotice?: NativeChatDeliveryNotice) {
  const content = deriveNativeChatRowContent(message.blocks)
  return (
    <NativeChatUserMessageRow
      message={message}
      markdown={content.markdown}
      prose={content.prose}
      rowRef={createRef()}
      onRefolded={() => {}}
      {...(deliveryNotice ? { deliveryNotice } : {})}
    />
  )
}

/** Whether the hover bar shows Reply, and which message the right-click menu would reply to. */
function offers(container: HTMLElement) {
  const words = container.querySelector('[data-native-chat-message-id]') ?? container
  const menu = readNativeChatContextMenuTarget(words, {
    root: null,
    composer: null,
    messageList: { messageCopyText: () => WORDS },
    linkContext: null
  })
  return {
    hover: container.querySelector('[data-native-chat-reply-action]') !== null,
    menu: menu.replyTo?.source.messageId ?? null
  }
}

const pendingSend = (patch: Partial<NativeChatPendingSend> = {}): NativeChatPendingSend => ({
  id: 'send-1',
  text: WORDS,
  sentAt: 1,
  ...patch
})

/** The pending terminal row the transcript shows for a send, as the real producer builds it. */
function pendingRow(send: NativeChatPendingSend, transcript: NativeChatMessage[] = []) {
  return pendingSendsAsMessages([send], transcript)[0] ?? null
}

it('a pending terminal send without a delivery notice offers no Reply, and its delivered row does', () => {
  const pending = pendingRow(pendingSend())!
  const view = render(row(pending), { wrapper: TooltipProvider })
  expect(offers(view.container)).toEqual({ hover: false, menu: null })
  // Settled: the transcript's row replaces it, under its own id.
  expect(pendingRow(pendingSend(), [delivered('m-1')])).toBeNull()
  view.rerender(row(delivered('m-1')))
  expect(offers(view.container)).toEqual({ hover: true, menu: 'm-1' })
})

it('an unconfirmed terminal send offers no Reply, with or without its notice', () => {
  const pending = pendingRow(pendingSend({ delivery: 'unconfirmed', writeUnconfirmedAt: 1 }))!
  const bare = render(row(pending), { wrapper: TooltipProvider })
  expect(offers(bare.container)).toEqual({ hover: false, menu: null })
  bare.unmount()
  const sending = render(row(pending, { sending: true }), { wrapper: TooltipProvider })
  expect(offers(sending.container)).toEqual({ hover: false, menu: null })
})

it('a launch prompt still starting offers no Reply, and its delivered row does', () => {
  const prompt = { tabId: 'tab-1', agent: 'claude' as const, text: WORDS, createdAt: 1 }
  const launching = launchPromptAsMessage(prompt)!
  expect(launching.pendingSend).toBeUndefined()
  const view = render(row(launching), { wrapper: TooltipProvider })
  expect(offers(view.container)).toEqual({ hover: false, menu: null })
  expect(launchPromptAsMessage(prompt, [delivered('m-2')])).toBeNull()
  view.rerender(row(delivered('m-2')))
  expect(offers(view.container)).toEqual({ hover: true, menu: 'm-2' })
})

it('the first message held while its workspace is created offers no Reply, and the started chat’s row does', () => {
  const held = pendingNativeChatHeldMessage('creation-1', WORDS)
  const view = render(row(held), { wrapper: TooltipProvider })
  expect(offers(view.container)).toEqual({ hover: false, menu: null })
  // The chat starts: its transcript's row has an id of its own.
  view.rerender(row(delivered('m-5')))
  expect(offers(view.container)).toEqual({ hover: true, menu: 'm-5' })
})

it('a row shown as not sent offers no Reply anywhere', () => {
  const view = render(row(delivered('m-3'), { text: 'Message not sent', onEdit: () => {} }), {
    wrapper: TooltipProvider
  })
  expect(offers(view.container)).toEqual({ hover: false, menu: null })
})

it('a delivered row offers Reply from both, naming its own message', () => {
  const view = render(row(delivered('m-4')), { wrapper: TooltipProvider })
  expect(offers(view.container)).toEqual({ hover: true, menu: 'm-4' })
})

it('a Slack asker’s message opening with an escaped quote shows as typed, with no reply chip', () => {
  const asker: ConnectorMessageAsker = {
    source: 'slack',
    userId: 'U1',
    name: 'Ann',
    role: 'owner',
    place: { kind: 'public_channel', id: 'C1' }
  }
  const prompt = connectorAskerPrompt('slack', {
    ...asker,
    context: [],
    text: '&gt; Replying to my earlier message:\n&gt; x'
  }).text
  const shown = connectorMessageShown({
    role: 'user',
    origin: 'connector',
    asker,
    blocks: [{ type: 'text', text: prompt }]
  })
  const message: NativeChatMessage = {
    ...delivered('m-6'),
    blocks: shown.blocks,
    drawnMarkdown: shown.drawnMarkdown,
    asker
  }
  const view = render(row(message), { wrapper: TooltipProvider })
  expect(view.container.textContent).not.toContain('Replied to')
  expect(view.container.textContent).toContain('Replying to my earlier message:')
})
