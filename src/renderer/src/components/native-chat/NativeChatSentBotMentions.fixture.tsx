import { useRef, type CSSProperties, type ReactNode } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from './appearance/native-chat-appearance-style'
import { NativeChatBotItemNoteRow } from './bot-items/NativeChatBotItemNoteRow'
import { NativeChatAssistantMessageRow } from './messages/rows/NativeChatAssistantMessageRow'
import { NativeChatUserMessageRow } from './messages/rows/NativeChatUserMessageRow'
import {
  NativeChatBotChatTitleContext,
  NativeChatMentionNamesContext,
  NativeChatSlackPeopleContext
} from './native-chat-markdown-mentions'

const MENTION_NAMES = [
  "Maya's CoS",
  'Eng - Review Desk',
  'UX Designer for Onboarding & Settings Flows'
] as const
const SLACK_PEOPLE = new Map([['U1', 'Alex']])
const CHAT_TITLE = () => 'Release notes'

const sentPrompt: NativeChatMessage = {
  id: 'user-1',
  role: 'user',
  blocks: [
    {
      type: 'text',
      text: "[Bot: Maya's CoS](bot:b-1) please review the release checklist with [Bot: Eng - Review Desk](bot-chat:b-2/c12345) and [Bot: UX Designer for Onboarding & Settings Flows](bot:b-3).\n\nKeep `@Maya's CoS`, @everyone, and <@U1> distinct from **bold text**."
    }
  ],
  timestamp: 1_800_000_000_000,
  source: 'transcript'
}

const agentReply: NativeChatMessage = {
  id: 'assistant-1',
  role: 'assistant',
  blocks: [
    { type: 'text', text: "Checked the checklist — looping in @Eng - Review Desk and @Maya's CoS." }
  ],
  timestamp: 1_800_000_005_000,
  source: 'transcript'
}

function SampleConversation({
  scheme,
  appearanceStyle
}: {
  scheme?: 'light' | 'dark'
  appearanceStyle?: CSSProperties
}): ReactNode {
  const userRef = useRef<HTMLDivElement>(null)
  const replyRef = useRef<HTMLDivElement>(null)
  const sentContent = deriveNativeChatRowContent(sentPrompt.blocks)
  const replyContent = deriveNativeChatRowContent(agentReply.blocks)

  return (
    <NativeChatMentionNamesContext.Provider value={MENTION_NAMES}>
      <NativeChatBotChatTitleContext.Provider value={CHAT_TITLE}>
        <NativeChatSlackPeopleContext.Provider value={SLACK_PEOPLE}>
          <div
            className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} @container flex flex-col gap-4 p-6`}
            data-native-chat-scheme={scheme}
            style={appearanceStyle}
          >
            <NativeChatUserMessageRow
              message={sentPrompt}
              markdown={sentContent.markdown}
              prose={sentContent.prose}
              rowRef={userRef}
              onRefolded={() => undefined}
            />
            <NativeChatAssistantMessageRow
              props={{
                message: agentReply,
                expandSignal: false,
                endsResponse: true,
                latestResponse: true,
                onScrollMessageToTop: () => undefined
              }}
              content={replyContent}
              run={undefined}
              rowRef={replyRef}
              scrollToTop={() => undefined}
            />
            <NativeChatBotItemNoteRow
              note={{
                noteId: 'note-1',
                by: 'owner',
                entries: [
                  {
                    uid: 'item-1',
                    number: 1,
                    title: 'Release sign-off',
                    status: 'working',
                    event: 'commented',
                    text: "Item note with [Bot: Maya's CoS](bot:b-1) stays unchanged."
                  }
                ]
              }}
            />
          </div>
        </NativeChatSlackPeopleContext.Provider>
      </NativeChatBotChatTitleContext.Provider>
    </NativeChatMentionNamesContext.Provider>
  )
}

const solarizedLightStyle = nativeChatAppearanceStyle(
  {
    theme: 'dark',
    terminalThemeDark: 'Solarized Light',
    nativeChatAppearance: { matchTerminalInterface: true }
  },
  720,
  true
)

const solarizedDarkStyle = nativeChatAppearanceStyle(
  {
    theme: 'light',
    terminalThemeLight: 'Solarized Dark',
    terminalUseSeparateLightTheme: true,
    nativeChatAppearance: { matchTerminalInterface: true }
  },
  720,
  false
)

export const transcript = defineFixture({
  width: 720,
  render: () => <SampleConversation />
})

export const solarizedLight = defineFixture({
  width: 720,
  render: () => (
    <SampleConversation
      scheme={solarizedLightStyle.colorScheme === 'dark' ? 'dark' : 'light'}
      appearanceStyle={solarizedLightStyle}
    />
  )
})

export const solarizedDark = defineFixture({
  width: 720,
  render: () => (
    <SampleConversation
      scheme={solarizedDarkStyle.colorScheme === 'light' ? 'light' : 'dark'}
      appearanceStyle={solarizedDarkStyle}
    />
  )
})
