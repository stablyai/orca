// The comment card of a question the bot took back: its lines read muted, marked Withdrawn, no quick
// replies. The card's other states are in BotItemCommentCard.fixture.tsx.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemAsk } from '../../../../../shared/bots/bot-item-ask'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { BotItemCommentCard } from './BotItemCommentCard'

const bot = { ...fixtureCos, name: 'Release helper' }
const item = makeTestBotItem(571, { title: 'Shorten the guide wording', status: 'needs_you' })

const MERGE: BotItemAsk = {
  context: [
    'Ready to merge: the guide PR.',
    '',
    '- Adds 3 short lines to each guide; no code change.',
    '- CI green (41 pass).'
  ].join('\n'),
  questions: [
    {
      prompt: 'Merge it now?',
      options: [{ label: 'Merge it' }, { label: 'Wait' }],
      recommended: 0
    }
  ]
}

const asked: BotItemEvent = {
  id: 'q1',
  kind: 'commented',
  actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
  data: { text: 'readable copy', ask: MERGE },
  at: new Date(2026, 10, 20, 14, 58).getTime()
}

function Withdrawn(): React.JSX.Element {
  return (
    <div className="flex flex-col bg-sidebar px-4 py-3">
      <BotItemCommentCard
        bot={bot}
        item={item}
        entry={{ event: asked, waiting: false, ended: 'withdrawn' }}
      />
    </div>
  )
}

export const withdrawn = defineFixture({ width: 340, render: () => <Withdrawn /> })
export const withdrawnWide = defineFixture({ width: 560, render: () => <Withdrawn /> })
