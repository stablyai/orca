import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItemAsk } from '../../../../../../shared/bots/items/bot-item-ask'
import type { BotItemEvent } from '../../../../../../shared/bots/items/bot-items'
import { BotItemCommentCard } from './BotItemCommentCard'
import type { BotItemQuickReplyActions } from '../questions/use-bot-item-question-steps'

const AT = new Date(2026, 10, 20, 14, 58).getTime()
const bot = { ...fixtureCos, name: 'Release helper' }
const item = makeTestBotItem(572, { title: 'Fix the tool connection', status: 'needs_you' })
const actions: BotItemQuickReplyActions = {
  send: () => {},
  edit: () => {},
  restore: () => true,
  type: () => {},
  otherDraftsScope: (askId) => `bot-item-other:fixture:${item.uid}:${askId}`
}

function ask(id: string, data: BotItemAsk): BotItemEvent {
  return {
    id,
    kind: 'commented',
    actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
    data: { text: 'readable copy', ask: data },
    at: AT
  }
}

function Card({ event }: { event: BotItemEvent }): React.JSX.Element {
  return (
    <div className="flex flex-col bg-sidebar px-4 py-3">
      <BotItemCommentCard
        bot={bot}
        item={item}
        entry={{ event, waiting: true }}
        quickReplies={actions}
      />
    </div>
  )
}

const FIX: BotItemAsk = {
  context: [
    'Some users cannot start a session when a tool is connected: Orca mixes up two ways of connecting to it.',
    '',
    '- A fix was written, but review found more problems.',
    '- You allowed us to repair failing tests without another review.'
  ].join('\n'),
  questions: [
    {
      prompt:
        'May we fix the three remaining issues and finish the checks, keeping review and merge held?',
      options: [{ label: 'Finish the fixes and checks (Recommended)' }, { label: 'Keep it held' }],
      recommended: 0
    }
  ]
}

// The question's block sits inset from the body on both sides; a 400px card keeps one-line replies whole.
export const inset = defineFixture({
  width: 448,
  render: () => <Card event={ask('q7', FIX)} />
})

// The most replies a question takes (8, then Other…): keys 1–9 reach every row.
export const manyReplies = defineFixture({
  width: 400,
  render: () => (
    <Card
      event={ask('q8', {
        ...FIX,
        questions: [
          {
            ...FIX.questions[0]!,
            options: Array.from({ length: 8 }, (_, i) => ({ label: `Option ${i + 1}` })),
            recommended: 0
          }
        ]
      })}
    />
  )
})

export const oneReply = defineFixture({
  width: 448,
  render: () => (
    <Card
      event={ask('q10', {
        ...FIX,
        questions: [{ ...FIX.questions[0]!, options: [{ label: 'Keep it held' }] }]
      })}
    />
  )
})

export const insetNarrow = defineFixture({
  width: 300,
  render: () => <Card event={ask('q9', FIX)} />
})
