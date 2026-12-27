import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/items/bot-items'
import { BotItemBody } from './BotItemView'

const workingSince = Date.now() - 20 * 60_000
const asker = { kind: 'bot' as const, botId: fixtureCos.id, chatId: 'chat-home' }
const item = makeTestBotItem(412, {
  title: 'Trim the release checklist',
  owner: { botId: fixtureCos.id, name: 'Release helper' },
  status: 'working',
  createdAt: workingSince,
  doneMeans: 'The checklist has one line per step and CI is green.',
  links: [
    {
      kind: 'dispatch',
      ref: 'ctx_release_checklist',
      latest: null,
      title: 'Trim the release checklist',
      state: 'working',
      agent: 'claude',
      host: null,
      startedAt: workingSince + 60_000,
      settledAt: null,
      report: null,
      pr: null
    }
  ]
})
const events: BotItemEvent[] = [
  { id: 'e70', kind: 'made', actor: asker, data: {}, at: workingSince },
  {
    id: 'e71',
    kind: 'status',
    actor: asker,
    data: { from: 'planned', to: 'working' },
    at: workingSince + 30_000
  }
]

// A live worker and no comments yet: the Activity rows tell the story, with no empty-state line.
export const workingNoComments = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-[520px] flex-col bg-sidebar">
      <BotItemBody
        bot={{ ...fixtureCos, name: 'Release helper' }}
        item={item}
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
    </div>
  )
})

// A timeline with nothing on it yet keeps the line, on the Activity label's edge.
export const emptyTimeline = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-[360px] flex-col bg-sidebar">
      <BotItemBody
        bot={{ ...fixtureCos, name: 'Release helper' }}
        item={{ ...item, links: [] }}
        view={{
          item: { ...item, links: [] },
          events: [],
          eventsRead: true,
          refreshed: true,
          hasEarlier: false,
          failed: false,
          deleted: false,
          loadEarlier: () => {},
          retry: () => {}
        }}
      />
    </div>
  )
})
