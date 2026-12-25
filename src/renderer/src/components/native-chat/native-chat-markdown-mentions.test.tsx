// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import { NativeChatBotItemNoteRow } from './bot-items/NativeChatBotItemNoteRow'
import { NativeChatAssistantMessageRow } from './messages/rows/NativeChatAssistantMessageRow'
import { NativeChatUserMessageRow } from './messages/rows/NativeChatUserMessageRow'
import {
  NativeChatBotChatTitleContext,
  NativeChatMentionEveryoneContext,
  NativeChatMentionNamesContext,
  NativeChatSlackPeopleContext
} from './native-chat-markdown-mentions'

afterEach(() => cleanup())

const SENT_BOT_SELECTOR =
  '[data-native-chat-message-author="user"] [data-native-chat-user-bubble] [data-orca-mention="bot"]'

const SLACK_PEOPLE = new Map([['U1', 'Alex']])
const MENTION_NAMES = ["Maya's CoS", 'Eng - Review Desk'] as const
const CLASSIFICATION_NAMES = ['Everyone Helper', 'Reviewer', 'Reviewer'] as const
const SINGLE_EVERYONE_NAMES = ['Everyone'] as const
const DUPLICATE_EVERYONE_NAMES = ['Everyone', 'Everyone'] as const
const REPLY_MENTION_NAMES = ["Maya's CoS"] as const
const BOT_CHAT_TITLE = () => 'Release notes'

function renderSentMessage(
  sending: boolean,
  text: string,
  names: readonly string[] = MENTION_NAMES,
  everyone = true
) {
  const message: NativeChatMessage = {
    id: sending ? 'user-sent' : 'user-history',
    role: 'user',
    blocks: [{ type: 'text', text }],
    timestamp: 1_800_000_000_000,
    source: 'transcript',
    ...(sending ? { sending: true } : {})
  }
  const content = deriveNativeChatRowContent(message.blocks)
  return render(
    <TooltipProvider>
      <NativeChatMentionNamesContext.Provider value={names}>
        <NativeChatMentionEveryoneContext.Provider value={everyone}>
          <NativeChatBotChatTitleContext.Provider value={BOT_CHAT_TITLE}>
            <NativeChatSlackPeopleContext.Provider value={SLACK_PEOPLE}>
              <NativeChatUserMessageRow
                message={message}
                markdown={content.markdown}
                prose={content.prose}
                rowRef={createRef()}
                onRefolded={() => {}}
              />
            </NativeChatSlackPeopleContext.Provider>
          </NativeChatBotChatTitleContext.Provider>
        </NativeChatMentionEveryoneContext.Provider>
      </NativeChatMentionNamesContext.Provider>
    </TooltipProvider>
  )
}

it('marks only sent bot mentions (including apostrophes and spaces) with data-orca-mention="bot" while leaving @everyone, Slack mentions, and inline code separate', () => {
  const text =
    "[Bot: Maya's CoS](bot:b-1) and @Maya's CoS please check [Bot: Eng - Review Desk](bot-chat:b-2/c12345), @everyone, <@U1>, and `@Maya's CoS`."

  for (const sending of [true, false]) {
    const { container, unmount } = renderSentMessage(sending, text)

    const botMentions = [...container.querySelectorAll(SENT_BOT_SELECTOR)].map(
      (el) => el.textContent
    )
    expect(botMentions).toEqual([
      "@Maya's CoS",
      "@Maya's CoS",
      '@Eng - Review Desk › Release notes'
    ])

    const nonBotMentions = [...container.querySelectorAll('[data-orca-mention="true"]')].map(
      (el) => el.textContent
    )
    expect(nonBotMentions).toEqual(['@everyone', '@Alex'])

    const codeChips = [...container.querySelectorAll('code [data-orca-mention]')]
    expect(codeChips).toEqual([])
    unmount()
  }
})

it('does not match agent replies or bot item comments with the sent user-bubble bot-mention selector', () => {
  const reply: NativeChatMessage = {
    id: 'assistant-1',
    role: 'assistant',
    blocks: [{ type: 'text', text: "Looping in @Maya's CoS now." }],
    timestamp: 1_800_000_005_000,
    source: 'transcript'
  }
  const replyContent = deriveNativeChatRowContent(reply.blocks)

  const { container } = render(
    <TooltipProvider>
      <NativeChatMentionNamesContext.Provider value={REPLY_MENTION_NAMES}>
        <NativeChatAssistantMessageRow
          props={{
            message: reply,
            expandSignal: false,
            endsResponse: true,
            latestResponse: true,
            onScrollMessageToTop: () => {}
          }}
          content={replyContent}
          run={undefined}
          rowRef={createRef()}
          scrollToTop={() => {}}
        />
        <NativeChatBotItemNoteRow
          note={{
            noteId: 'n1',
            by: 'owner',
            entries: [
              {
                uid: 'item-1',
                number: 1,
                title: 'Check copy',
                status: 'working',
                event: 'commented',
                text: "ask [Bot: Maya's CoS](bot:b-1) about this"
              }
            ]
          }}
        />
      </NativeChatMentionNamesContext.Provider>
    </TooltipProvider>
  )

  expect(container.querySelectorAll('[data-orca-mention="bot"]').length).toBe(2)
  expect(container.querySelectorAll(SENT_BOT_SELECTOR).length).toBe(0)
})

it('preserves member, ambiguous, literal Everyone namesake, and enabled/disabled broadcast markings', () => {
  const groupRender = renderSentMessage(
    false,
    '@Everyone Helper, @Reviewer, @everyone, @EVERYONE, and @ghost please review.',
    CLASSIFICATION_NAMES,
    true
  )
  expect(
    [...groupRender.container.querySelectorAll(SENT_BOT_SELECTOR)].map((el) => el.textContent)
  ).toEqual(['@Everyone Helper', '@Reviewer'])
  expect(
    [...groupRender.container.querySelectorAll('[data-orca-mention="true"]')].map(
      (el) => el.textContent
    )
  ).toEqual(['@everyone', '@EVERYONE'])
  groupRender.unmount()

  const disabledBroadcast = renderSentMessage(
    false,
    '@everyone and @Everyone Helper check in.',
    CLASSIFICATION_NAMES,
    false
  )
  expect(
    [...disabledBroadcast.container.querySelectorAll(SENT_BOT_SELECTOR)].map((el) => el.textContent)
  ).toEqual(['@Everyone Helper'])
  expect(disabledBroadcast.container.querySelectorAll('[data-orca-mention="true"]').length).toBe(0)
  disabledBroadcast.unmount()

  for (const names of [SINGLE_EVERYONE_NAMES, DUPLICATE_EVERYONE_NAMES]) {
    for (const everyone of [true, false]) {
      const namesake = renderSentMessage(false, 'Ask @Everyone please.', names, everyone)
      expect(
        [...namesake.container.querySelectorAll(SENT_BOT_SELECTOR)].map((el) => el.textContent)
      ).toEqual(['@Everyone'])
      expect(namesake.container.querySelectorAll('[data-orca-mention="true"]').length).toBe(0)
      namesake.unmount()
    }
  }
})
