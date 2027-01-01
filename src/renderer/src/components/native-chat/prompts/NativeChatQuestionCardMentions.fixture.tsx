import { defineFixture } from '@/component-fixtures/component-fixture'
import { BotAvatarTile } from '@/components/bots/avatars/BotAvatar'
import { nativeChatAppearanceStyle } from '../appearance/native-chat-appearance-style'
import {
  NativeChatBotChatRoomContext,
  type NativeChatBotChatRoom
} from '../native-chat-room-context'
import { NativeChatQuestionCard } from './NativeChatQuestionCard'
import { NativeChatResolutionReceipt } from './NativeChatResolutionReceipt'

const SEEDED_BOT_ROOM: NativeChatBotChatRoom = {
  withFiles: true,
  placeholder: 'Ask anything, @ or /',
  mentions: [
    {
      name: 'Garden',
      id: 'bot-garden',
      key: 'local:bot-garden',
      recentKey: 'local:bot-garden',
      icon: <BotAvatarTile src={null} fallback="🌱" className="size-4.5 shrink-0" />,
      detail: 'Review open pull requests for the garden planner.'
    },
    {
      name: 'Sketch',
      id: 'bot-sketch',
      key: 'local:bot-sketch',
      recentKey: 'local:bot-sketch',
      icon: <BotAvatarTile src={null} fallback="🎨" className="size-4.5 shrink-0" />,
      detail: 'Review form labels and diagrams.'
    },
    {
      name: 'Compass',
      id: 'bot-compass',
      key: 'local:bot-compass',
      recentKey: 'local:bot-compass',
      icon: <BotAvatarTile src={null} fallback="🧭" className="size-4.5 shrink-0" />,
      detail: 'Triage incoming requests.'
    }
  ],
  token: (value) => {
    const id = value.replace(/^local:/, '')
    const name = id === 'bot-garden' ? 'Garden' : id === 'bot-sketch' ? 'Sketch' : 'Compass'
    return `[Bot: ${name}](bot:${id})`
  }
}

function QuestionWithBots({ paddingTop = 16 }: { paddingTop?: number }) {
  return (
    <NativeChatBotChatRoomContext.Provider value={SEEDED_BOT_ROOM}>
      <div
        className="native-chat-appearance bg-chat-canvas px-4 pb-4"
        style={{ ...nativeChatAppearanceStyle({}), paddingTop }}
      >
        <NativeChatQuestionCard
          prompt={{
            questions: [
              {
                question: 'Which reviewer should check the draft before shipping?',
                multiSelect: false,
                options: [
                  { label: 'Review locally', description: 'Check the diff in this chat.' },
                  { label: 'Skip review', description: 'Continue without another check.' }
                ]
              }
            ]
          }}
          onAnswer={() => {}}
          onCancel={() => {}}
        />
      </div>
    </NativeChatBotChatRoomContext.Provider>
  )
}

export const botMentionPicker = defineFixture({
  width: 560,
  render: () => <QuestionWithBots paddingTop={80} />,
  interact: async (frame) => {
    const field = frame.querySelector<HTMLTextAreaElement>('[data-native-chat-answer-field]')!
    field.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    setter.call(field, 'Ask @')
    field.setSelectionRange(5, 5)
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
  }
})

export const botMentionPicked = defineFixture({
  width: 560,
  render: () => <QuestionWithBots />,
  interact: async (frame) => {
    const field = frame.querySelector<HTMLTextAreaElement>('[data-native-chat-answer-field]')!
    field.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    setter.call(field, 'Ask @ga')
    field.setSelectionRange(7, 7)
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise(requestAnimationFrame)
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
    await new Promise(requestAnimationFrame)
  }
})

export const botMentionReceipt = defineFixture({
  width: 560,
  render: () => (
    <div
      className="native-chat-appearance bg-chat-canvas p-4"
      style={nativeChatAppearanceStyle({})}
    >
      <NativeChatResolutionReceipt
        body={{
          kind: 'question',
          question: 'Which reviewer should check the draft before shipping?',
          options: [
            { id: 'local', label: 'Review locally' },
            { id: 'skip', label: 'Skip review' }
          ],
          freeTextQuestionId: 'q1',
          resolution: {
            state: 'resolved',
            selectedOptionId: 'q1:Ask%20%5BBot%3A%20Garden%5D(bot%3Abot-garden)%20to%20review',
            answers: [
              {
                questionId: 'q1',
                optionIds: [],
                other: 'Ask [Bot: Garden](bot:bot-garden) to review'
              }
            ],
            resolvedBy: 'desktop-renderer',
            resolvedAt: new Date(2026, 11, 29, 10, 0).getTime()
          }
        }}
      />
    </div>
  )
})
