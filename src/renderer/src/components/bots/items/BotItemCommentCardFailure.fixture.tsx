import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { BotItemCommentCard } from './BotItemCommentCard'

const AT = new Date(2026, 10, 20, 14, 58).getTime()
const bot = { ...fixtureCos, name: 'Release helper' }
const item = makeTestBotItem(571, { title: 'Shorten the guide wording', status: 'needs_you' })

function ownerReply(id: string, text: string): BotItemEvent {
  return { id, kind: 'commented', actor: { kind: 'owner' }, data: { text }, at: AT }
}

// Definite failure keeps Retry; unknown delivery on an older host shows May have arrived without Retry.
export const failedStates = defineFixture({
  width: 380,
  render: () => (
    <div className="flex flex-col bg-sidebar px-4 py-3">
      <BotItemCommentCard
        bot={bot}
        item={item}
        entry={{ event: ownerReply('f1', 'Ship the hotfix now'), waiting: false }}
        notice={{ kind: 'failure', canRetry: true }}
        onRetry={() => {}}
        onDiscard={() => {}}
      />
      <BotItemCommentCard
        bot={bot}
        item={item}
        entry={{ event: ownerReply('f2', 'Merge it'), waiting: false }}
        notice={{ kind: 'failure', canRetry: false }}
        onRetry={() => {}}
        onDiscard={() => {}}
      />
    </div>
  )
})
