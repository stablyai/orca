import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../../component-fixtures/fixture-bot-panel'
import { stubBots } from '../../../../component-fixtures/fixture-bots'
import { mascotAvatar } from '#shared/bot-avatar'
import { makeTestBotItem } from '../../../../../../shared/bots/items/bot-item.test-fixture'
import { botItemQuestionShape } from '#shared/bots/items/bot-item-ask'
import {
  botItemHeldAnswer,
  botItemHeldAnswersComment
} from '#shared/bots/items/bot-item-held-answers'
import { agentReferenceNote } from '#shared/orchestration/mailbox/orchestration-agent-reference'
import { BotItemCommentCard } from '../comments/BotItemCommentCard'
import { BotItemFoldedLine } from './BotItemFoldedAnswer'

const bot = { ...fixtureCos, name: 'Release helper' }
const item = makeTestBotItem(571, { title: 'Prepare the release notes', status: 'needs_you' })

const OTHER_FIELD = '[contenteditable="true"]'

/** Without the words a shot in the other theme left in the ask's draft. */
function focusEmptyOther(frame: HTMLElement): HTMLElement | null {
  const field = frame.querySelector<HTMLElement>(OTHER_FIELD)
  field?.focus()
  document.execCommand('selectAll')
  document.execCommand('delete')
  return field
}

function PendingQuestion(): React.JSX.Element {
  return (
    <div className="bg-sidebar px-4 py-3">
      <BotItemCommentCard
        bot={bot}
        item={item}
        entry={{
          waiting: true,
          event: {
            id: 'review-question',
            kind: 'commented',
            actor: { kind: 'bot', botId: bot.id, chatId: 'chat-home' },
            at: new Date(2026, 10, 20, 14, 58).getTime(),
            data: {
              text: 'The release note draft is ready.',
              ask: {
                context: 'Both drafts include the same screenshots and release date.',
                questions: [
                  {
                    prompt: 'Which draft should we publish?',
                    options: [
                      { label: 'Lead with faster startup' },
                      { label: 'Lead with the review flow' },
                      { label: 'Revise both drafts' }
                    ],
                    recommended: 0
                  }
                ]
              }
            }
          }
        }}
        quickReplies={{
          send: () => {},
          edit: () => {},
          restore: () => true,
          type: () => {},
          otherDraftsScope: (askId) => `bot-item-other:fixture:${item.uid}:${askId}`
        }}
      />
    </div>
  )
}

export const otherLong = defineFixture({
  width: 340,
  interact: (frame) => {
    focusEmptyOther(frame)
    document.execCommand(
      'insertText',
      false,
      'Lead with the faster startup. Mention the review flow in the second paragraph and explain where to find the new controls. Use the same screenshots so readers can compare the changes against the last release. Ask the docs team to read the draft before it goes out, and use their feedback to tighten the heading and the first paragraph. Then schedule the note for the morning after the guide is published.'
    )
  },
  render: () => <PendingQuestion />
})

export const otherPasted = defineFixture({
  width: 340,
  interact: (frame) => {
    const field = focusEmptyOther(frame)
    document.execCommand('insertText', false, 'Keep the startup draft and link to this review: ')
    const clipboardData = new DataTransfer()
    clipboardData.setData(
      'text/plain',
      'https://example.com/docs/releases/review/faster-startup-and-the-new-review-flow?draft=release-notes&view=complete\nThe draft includes the startup timings, links to the updated guide, and the review notes. Please confirm the heading, the screenshots, and the order of the sections before we send it. The last item to check is the publication date.'
    )
    field?.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData })
    )
  },
  render: () => <PendingQuestion />
})

const wait = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 400))

async function typeText(text: string): Promise<void> {
  document.execCommand('insertText', false, text)
  await wait()
}

/** The bots and the chats `@` offers, answered without a runtime. */
function stubMentions(): void {
  stubBots(
    [bot, { ...bot, id: 'bot-docs', name: 'Docs helper', avatar: mascotAvatar('B1') }],
    { 'bot-docs': 'Keeps the guides current' },
    {
      results: {
        'agent.list': {
          agents: [
            {
              kind: 'chat',
              orcaSessionId: 'chat_docsreview',
              title: 'Docs review',
              agent: 'claude',
              workspace: 'website/main',
              worktreeId: 'website',
              paneKey: 'docs-review'
            }
          ]
        },
        'terminal.list': { terminals: [] }
      }
    }
  )
}

// `@` in Other…: the bots, chats and terminals the comment box offers.
export const otherMentionList = defineFixture({
  width: 340,
  setup: stubMentions,
  interact: (frame) => {
    focusEmptyOther(frame)
    return typeText('Ask @Docs')
  },
  render: () => <PendingQuestion />
})

// A picked chat is a chip among the typed words.
export const otherMentioned = defineFixture({
  width: 340,
  setup: stubMentions,
  interact: async (frame) => {
    const field = focusEmptyOther(frame)
    await typeText('Ask @review')
    field?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
    await wait()
    await typeText('to check the dates first')
  },
  render: () => <PendingQuestion />
})

const TWO_QUESTIONS = {
  ask: {
    questions: ['Who checks the dates?', 'Who tells the readers?'].map((prompt) => ({
      prompt,
      options: [{ label: 'I do' }, { label: 'Nobody' }]
    }))
  }
}
const MENTION_ANSWERS = [
  botItemHeldAnswer(
    `Ask @Docs review first\n\n${agentReferenceNote('Docs review', 'orca_session_id:chat_docsreview', 'chat')}`
  ),
  botItemHeldAnswer('[Bot: Docs helper](bot:bot-docs) does')
]

// Answers that mention a chat and a bot: held on the waiting card, then posted as one comment.
export const mentionAnswers = defineFixture({
  width: 340,
  setup: stubMentions,
  render: () => {
    const shape = botItemQuestionShape(TWO_QUESTIONS)
    const answer = {
      id: 'mention-answer',
      kind: 'commented' as const,
      actor: { kind: 'owner' as const },
      at: new Date(2026, 10, 20, 15, 4).getTime(),
      data: { text: botItemHeldAnswersComment(shape, MENTION_ANSWERS).text }
    }
    return (
      <div className="space-y-3 bg-sidebar px-4 py-3">
        <div className="rounded-xl border border-border bg-card px-3.5 py-3">
          {shape.decisions.map(({ question }, index) => (
            <BotItemFoldedLine
              key={question}
              question={question}
              answer={MENTION_ANSWERS[index]}
              onOpen={() => {}}
            />
          ))}
        </div>
        <BotItemCommentCard
          bot={bot}
          item={item}
          entry={{
            answers: [answer, answer],
            byOrder: [false, false],
            event: {
              id: 'mention-question',
              kind: 'commented',
              actor: { kind: 'bot', botId: bot.id, chatId: 'chat-home' },
              at: new Date(2026, 10, 20, 14, 58).getTime(),
              data: { text: 'Two people are needed.', ...TWO_QUESTIONS }
            }
          }}
        />
      </div>
    )
  },
  interact: (frame) => {
    frame.querySelector<HTMLElement>('button[aria-expanded="false"]')?.click()
  }
})
