import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { botItemQuestionView } from '../../../../../shared/bots/bot-item-question-view'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { updateNativeChatComposerDraft } from '../../native-chat/drafts/native-chat-composer-draft-store'
import { botItemHeldAnswersScope } from './bot-item-held-answers'
import { botItemCommentDraftScope } from './bot-item-comment-draft'
import { BotItemBody } from './BotItemView'
import { BotItemPaneFrame } from './BotItemPane'

const bot = { ...fixtureCos, name: 'Release helper' }
const actor = { kind: 'bot', botId: bot.id, chatId: 'chat-home' } as const
const createdAt = new Date(2026, 10, 18, 10, 30).getTime()
const context = [
  'The checkout build has passed the last 40 test runs. The last release needed two fixes after rollout.',
  '',
  '- The pilot group covers both stores and all payment providers.',
  '- A full rollout reaches everyone before the holiday freeze.',
  '- We can roll back either change in about five minutes.'
].join('\n')
const ask = {
  text: context,
  ask: {
    context,
    questions: [
      {
        prompt: 'Who should get the new checkout first?',
        options: [
          { label: 'Start with the pilot group' },
          { label: 'Release to everyone' },
          { label: 'Wait until January' }
        ],
        recommended: 0
      },
      {
        prompt: 'Which team should I notify when the rollout starts?',
        options: [{ label: 'Support' }, { label: 'Engineering' }, { label: 'Both teams' }]
      }
    ]
  }
}
const item = makeTestBotItem(283, {
  uid: 'checkout-rollout',
  title: 'Plan the checkout rollout',
  owner: { botId: bot.id, name: bot.name },
  createdAt,
  status: 'needs_you',
  question: botItemQuestionView('e41', ask)
})
const events: BotItemEvent[] = [
  ...Array.from({ length: 40 }, (_, i) => ({
    id: `e${i + 1}`,
    kind: 'commented' as const,
    actor,
    at: createdAt + i * 60_000,
    data: { text: `Checkout run ${i + 1} passed. No payment errors in the pilot store.` }
  })),
  { id: 'e41', kind: 'commented', actor, at: createdAt + 40 * 60_000, data: ask }
]

function Thread({ grouped = false }: { grouped?: boolean }): React.JSX.Element {
  return (
    <div className="flex h-[620px] flex-col bg-sidebar">
      <BotItemPaneFrame
        owner={grouped ? bot : null}
        walk={{
          uid: item.uid,
          place: { index: 3, total: 18 },
          pending: false,
          failed: false,
          canStep: () => true,
          open: () => {},
          step: () => {},
          retry: () => {},
          markGone: () => {},
          close: () => null
        }}
        offline={false}
        onBack={() => {}}
      >
        {({ comment, nav }) => (
          <BotItemBody
            bot={bot}
            item={item}
            nav={nav}
            commentRef={comment}
            view={{
              item,
              events,
              eventsRead: true,
              refreshed: true,
              hasEarlier: false,
              failed: false,
              deleted: false,
              loadEarlier: () => {},
              retry: () => {}
            }}
          />
        )}
      </BotItemPaneFrame>
    </div>
  )
}

export const waiting = defineFixture({
  width: 360,
  setup: () => {
    stubBots([bot])
    updateNativeChatComposerDraft(
      botItemHeldAnswersScope(bot, item.uid, 'e41'),
      { text: '' },
      'immediate'
    )
    updateNativeChatComposerDraft(
      botItemCommentDraftScope(bot, item.uid),
      { text: '' },
      'immediate'
    )
  },
  render: () => <Thread />
})
export const narrow = defineFixture({ ...waiting, width: 260 })
export const group = defineFixture({ ...waiting, render: () => <Thread grouped /> })
