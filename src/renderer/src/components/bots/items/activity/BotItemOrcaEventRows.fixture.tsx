import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../../shared/bots/items/bot-items'
import { BotItemActivityList } from './BotItemActivityList'

const AT = new Date(2026, 10, 20, 15, 56).getTime()
const bot = { ...fixtureCos, name: 'Release helper' }
const item = makeTestBotItem(941, {
  title: 'Run the staging migration',
  owner: { botId: fixtureCos.id, name: 'Release helper' },
  status: 'working'
})
const minutes = (n: number): number => AT + n * 60_000
const orca = { kind: 'orca' as const, why: 'usage-limit' }

// Orca's own moves to and from Waiting between a bot comment and an owner comment.
const events: BotItemEvent[] = [
  {
    id: 'o1',
    kind: 'commented',
    actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
    data: { text: 'Started the staging migration; checks run next.' },
    at: minutes(0)
  },
  {
    id: 'o2',
    kind: 'status',
    actor: orca,
    data: { from: 'working', to: 'waiting', note: 'Claude usage limit reached' },
    at: minutes(5)
  },
  {
    id: 'o3',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'Fine to pick it back up after the reset.' },
    at: minutes(9)
  },
  {
    id: 'o4',
    kind: 'status',
    actor: orca,
    data: { from: 'waiting', to: 'working' },
    at: minutes(60)
  }
]

export const betweenComments = defineFixture({
  width: 520,
  render: () => (
    <div className="bg-sidebar px-3.5 py-3">
      <BotItemActivityList bot={bot} item={item} events={events} />
    </div>
  )
})
