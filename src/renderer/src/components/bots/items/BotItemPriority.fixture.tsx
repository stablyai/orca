import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import type { Bot } from '../../../../../shared/bot-types'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { groupBotItems } from '../../../../../shared/bots/bot-item-groups'
import { BotItemsList } from './BotItemsList'
import { BotItemBody } from './BotItemView'

const now = Date.now()
const min = 60_000
const hour = 60 * min

const bot: Bot = {
  id: 'fixture-bot',
  name: 'Bot builder',
  hostId: 'local',
  folder: 'bot-builder',
  folderWorkspaceId: 'w1',
  agent: 'codex',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: null,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
}

const listItems = [
  makeTestBotItem(81, {
    title: 'Fix crash on workspace switch',
    status: 'needs_you',
    priority: 'urgent',
    question: { eventId: 'e81', text: 'Ship the hotfix in today’s build?' },
    lastActivityAt: now - 15 * min
  }),
  makeTestBotItem(80, {
    title: 'Verify relay reconnect on sleep wake',
    status: 'working',
    priority: 'high',
    lastActivityAt: now - 40 * min
  }),
  makeTestBotItem(79, {
    title: 'Add priority picker to item detail',
    status: 'working',
    priority: 'medium',
    lastActivityAt: now - 2 * hour
  }),
  makeTestBotItem(78, {
    title: 'Tidy up older workspace cache logs',
    status: 'working',
    priority: 'low',
    lastActivityAt: now - 5 * hour
  }),
  makeTestBotItem(77, {
    title: 'Unprioritized follow-up item stays clean',
    status: 'working',
    priority: null,
    lastActivityAt: now - 8 * hour
  })
]

// 4-level priority indicators in the item list: Urgent, High, Medium, Low, and unset (no icon).
export const list = defineFixture({
  width: 340,
  render: () => (
    <div className="@container bg-sidebar p-1">
      <BotItemsList
        bot={bot}
        groups={groupBotItems(listItems, 5, now, 'e10')}
        seenEventId="e10"
        closedTotal={0}
        onMoreClosed={null}
        staleDays={5}
        now={now}
        onOpen={() => {}}
      />
    </div>
  )
})

const detailItem = makeTestBotItem(81, {
  title: 'Fix crash on workspace switch',
  owner: { botId: fixtureCos.id, name: fixtureCos.name },
  status: 'working',
  priority: 'high',
  description: 'Switching worktrees while a terminal reconnects can throw an unhandled error.',
  createdAt: now - 2 * hour,
  updatedAt: now - 20 * min,
  lastActivityAt: now - 20 * min
})

const detailView = {
  item: detailItem,
  events: [
    {
      id: 'e70',
      kind: 'made' as const,
      actor: { kind: 'bot' as const, botId: fixtureCos.id, chatId: 'chat-home' },
      data: { title: detailItem.title, status: 'working', priority: 'medium' },
      at: now - 2 * hour
    },
    {
      id: 'e71',
      kind: 'edited' as const,
      actor: { kind: 'owner' as const },
      data: { fields: { priority: { from: 'medium', to: 'high' } } },
      at: now - 20 * min
    }
  ],
  eventsRead: true,
  hasEarlier: false,
  failed: false,
  deleted: false,
  loadEarlier: () => {},
  retry: () => {}
}

// Item detail with priority set, priority picker open, and priority change in Activity.
export const detailPicker = defineFixture({
  width: 360,
  setup: () => stubBots([fixtureCos]),
  render: () => (
    <div className="flex h-[480px] flex-col bg-sidebar">
      <BotItemBody bot={fixtureCos} item={detailItem} view={detailView} />
    </div>
  ),
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('[data-bot-item-priority-trigger]')?.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerType: 'mouse'
      })
    )
    await new Promise((resolve) => setTimeout(resolve, 160))
  }
})
