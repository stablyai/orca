import { defineFixture } from '../../../component-fixtures/component-fixture'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import type { BotItemShow } from '@/components/bots/items/use-bot-items'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { BotItemNoteView } from '../../../../../shared/bots/bot-item-note'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { NativeChatBotItemNoteRow } from './NativeChatBotItemNoteRow'

const at = Date.parse('2026-11-14T15:14:00Z')
const chipBot = { ...fixtureCos, id: 'bot-chip', folder: 'chip', folderWorkspaceId: 'fw-chip' }
const chipWorkspace = folderWorkspaceKey(chipBot.folderWorkspaceId)
const chipUid = 'item-live'
const asked: BotItemNoteView = {
  noteId: 'asked-live',
  by: 'bot',
  entries: [
    {
      uid: chipUid,
      number: 5,
      title: 'Share links: view-only?',
      status: 'needs_you',
      event: 'commented',
      text: 'Which default should new links get?'
    },
    {
      uid: chipUid,
      number: 5,
      title: 'Share links: view-only?',
      status: 'needs_you',
      event: 'status',
      from: 'working',
      to: 'needs_you'
    }
  ]
}

const liveItem = (status: BotItem['status']): BotItem => ({
  uid: chipUid,
  number: 5,
  owner: { botId: chipBot.id, name: chipBot.name },
  title: 'Share links: view-only?',
  description: null,
  doneMeans: null,
  status,
  chat: { id: 'chat', kind: 'home', title: null },
  madeBy: null,
  question: { eventId: 'e2', text: 'Which default should new links get?' },
  closeNote: null,
  wait: null,
  links: [],
  version: 3,
  lastEventId: 'e3',
  othersLastEventId: 'e3',
  snoozedUntil: null,
  lastActivityAt: at,
  createdAt: at,
  updatedAt: at,
  closedAt: status === 'done' ? at : null
})

const seed = (result: BotItemShow) => (): void => {
  stubBots([chipBot], undefined, {
    results: { 'bots.items.owner.show': result }
  })
}

const render = (): React.JSX.Element => (
  <div className="bg-chat-pane p-4">
    <NativeChatBotItemNoteRow note={asked} timestamp={at} />
  </div>
)

export const chipLiveNeedsYou = defineFixture({
  width: 680,
  store: { activeWorktreeId: chipWorkspace },
  setup: seed({ item: liveItem('needs_you'), events: [] }),
  render
})

export const chipLiveDone = defineFixture({
  width: 680,
  store: { activeWorktreeId: chipWorkspace },
  setup: seed({ item: liveItem('done'), events: [] }),
  render
})

export const chipLiveWorking = defineFixture({
  width: 680,
  store: { activeWorktreeId: chipWorkspace },
  setup: seed({ item: liveItem('working'), events: [] }),
  render
})

const noticeResult: BotItemShow = { item: liveItem('needs_you'), events: [] }
export const chipUpdatesOnNotice = defineFixture({
  width: 680,
  store: { activeWorktreeId: chipWorkspace },
  setup: () => {
    noticeResult.item = liveItem('needs_you')
    seed(noticeResult)()
  },
  render,
  interact: async () => {
    await new Promise((resolve) => setTimeout(resolve, 200))
    noticeResult.item = liveItem('done')
    emitBotsChangedWindowEvent('local', { botIds: [chipBot.id], kinds: ['items'] })
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
})
