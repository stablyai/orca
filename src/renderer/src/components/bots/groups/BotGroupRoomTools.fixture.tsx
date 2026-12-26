import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { BotGroupChatHeader } from './BotGroupChatHeader'
import { BotGroupScheduleDialog } from './BotGroupScheduleDialog'
import { BotGroupScheduledDialog } from './BotGroupScheduledDialog'

const group: BotGroup = {
  id: 'group',
  name: 'Release squad',
  hostId: 'local',
  revision: 1,
  folder: 'group-release-squad',
  folderWorkspaceId: 'home',
  createdAt: 0,
  replyMode: { kind: 'all' },
  members: [],
  threads: [{ id: 'bot-group-thread-1', createdAt: 0, members: [], title: 'DEMO-12 review' }]
}
const at = new Date(2030, 0, 15, 9).getTime()

const setup = () =>
  stubBots([], undefined, {
    results: {
      'bots.groups.search': {
        hits: [
          {
            postId: 'a',
            threadId: 'bot-group-thread-1',
            threadTitle: 'DEMO-12 review',
            author: { id: 'gus', name: 'Gus' },
            text: 'Approved, with one correction: the rollout is 25%, not 50%.',
            at
          },
          {
            postId: 'b',
            author: { id: null, name: 'Owner' },
            text: 'What rollout did we agree on?',
            at
          }
        ]
      },
      'bots.groups.scheduled': {
        posts: [
          {
            id: 's',
            groupId: 'group',
            author: { id: null, name: 'Owner' },
            text: '@everyone post your stand-up notes',
            dueAt: at
          }
        ]
      }
    }
  })

export const search = defineFixture({
  width: 640,
  setup,
  render: () => (
    <div className="h-96">
      <BotGroupChatHeader
        group={group}
        threadId={undefined}
        title={group.name}
        searching
        onSearching={() => {}}
      />
    </div>
  ),
  interact: async () => {
    await new Promise((resolve) => setTimeout(resolve, 200))
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Search this group"]')
    if (input) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        input,
        'rollout'
      )
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
})

export const schedule = defineFixture({
  width: 640,
  setup,
  render: () => (
    <div className="h-[360px]">
      <BotGroupScheduleDialog
        group={group}
        threadId="bot-group-thread-1"
        onSchedule={async () => {}}
        onClose={() => {}}
      />
    </div>
  )
})

export const scheduled = defineFixture({
  width: 640,
  setup,
  render: () => (
    <div className="h-[360px]">
      <BotGroupScheduledDialog group={group} onClose={() => {}} />
    </div>
  )
})
