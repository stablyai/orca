import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { mascotAvatar } from '../../../../../shared/bot-avatar'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import { BotItemBody } from './BotItemView'

const fixtureReleaseBot = {
  ...fixtureCos,
  id: 'bot-release',
  name: 'Release Bot',
  folder: 'release-bot',
  folderWorkspaceId: 'fw-release',
  avatar: mascotAvatar('B1'),
  chatSessionId: 'chat-release'
}

const fixtureTriageBot = {
  ...fixtureCos,
  id: 'bot-triage',
  name: 'Triage Bot',
  folder: 'triage-bot',
  folderWorkspaceId: 'fw-triage',
  avatar: mascotAvatar('E1'),
  paused: true,
  chatSessionId: 'chat-triage'
}

const baseView = {
  eventsRead: true,
  refreshed: true,
  hasEarlier: false,
  failed: false,
  deleted: false,
  loadEarlier: () => {},
  retry: () => {}
}

const reassignedItem = makeTestBotItem(312, {
  title: 'Backport reconnect guard to release branch',
  description: 'Carry the reconnect guard fix onto the release branch after CI is green.',
  doneMeans: 'Cherry-pick PR merged and release check green.',
  owner: { botId: fixtureReleaseBot.id, name: fixtureReleaseBot.name },
  assignee: { kind: 'bot', botId: fixtureReleaseBot.id, name: fixtureReleaseBot.name },
  status: 'working',
  createdAt: Date.now() - 45 * 60_000,
  updatedAt: Date.now() - 10 * 60_000,
  lastActivityAt: Date.now() - 10 * 60_000
})

const reassignedView = {
  ...baseView,
  item: reassignedItem,
  events: [
    {
      id: 'e70',
      kind: 'made' as const,
      actor: { kind: 'bot' as const, botId: fixtureCos.id, chatId: 'chat-cos' },
      data: { title: reassignedItem.title, status: 'working' },
      at: Date.now() - 45 * 60_000
    },
    {
      id: 'e71',
      kind: 'reassigned' as const,
      actor: { kind: 'owner' as const },
      data: {
        from: { kind: 'bot', botId: fixtureCos.id, name: fixtureCos.name },
        to: { kind: 'bot', botId: fixtureReleaseBot.id, name: fixtureReleaseBot.name },
        note: 'Release Bot owns the release branch.'
      },
      at: Date.now() - 10 * 60_000
    }
  ]
}

// Assignee picker open in the item detail view: You plus long-lived bots on the same host, never workers.
export const assigneePicker = defineFixture({
  width: 360,
  setup: () => {
    stubBots([fixtureCos, fixtureReleaseBot, fixtureTriageBot])
  },
  render: () => (
    <div className="flex h-[560px] flex-col bg-sidebar">
      <BotItemBody bot={fixtureReleaseBot} item={reassignedItem} view={reassignedView} />
    </div>
  ),
  interact: async (frame) => {
    const trigger = frame.querySelector<HTMLButtonElement>('button[aria-label^="Assignee:"]')
    trigger?.dispatchEvent(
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

const ownerAssignedItem = makeTestBotItem(313, {
  title: 'Approve App Store release notes',
  description: 'Final copy review before submitting the build.',
  owner: { botId: fixtureCos.id, name: fixtureCos.name },
  assignee: { kind: 'owner' },
  status: 'needs_you',
  createdAt: Date.now() - 30 * 60_000,
  updatedAt: Date.now() - 5 * 60_000,
  lastActivityAt: Date.now() - 5 * 60_000
})

const ownerAssignedView = {
  ...baseView,
  item: ownerAssignedItem,
  events: [
    {
      id: 'e80',
      kind: 'made' as const,
      actor: { kind: 'bot' as const, botId: fixtureCos.id, chatId: 'chat-cos' },
      data: { title: ownerAssignedItem.title, status: 'working' },
      at: Date.now() - 30 * 60_000
    },
    {
      id: 'e81',
      kind: 'reassigned' as const,
      actor: { kind: 'bot' as const, botId: fixtureCos.id, chatId: 'chat-cos' },
      data: {
        from: { kind: 'bot', botId: fixtureCos.id, name: fixtureCos.name },
        to: { kind: 'owner' },
        note: 'Ready for your final read-through.'
      },
      at: Date.now() - 5 * 60_000
    }
  ]
}

// Reassigned to owner (You): shows You as assignee and the handoff event in Activity.
export const assignedToOwner = defineFixture({
  width: 360,
  setup: () => {
    stubBots([fixtureCos, fixtureReleaseBot, fixtureTriageBot])
  },
  render: () => (
    <div className="flex h-[520px] flex-col bg-sidebar">
      <BotItemBody bot={fixtureCos} item={ownerAssignedItem} view={ownerAssignedView} />
    </div>
  )
})
