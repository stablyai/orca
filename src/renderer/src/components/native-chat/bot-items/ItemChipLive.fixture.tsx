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

let showCalls = 0
function stubOverlappingReads(): void {
  showCalls = 0
  stubBots([chipBot])
  const runtime = window.api.runtime
  const fallback = runtime.call
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    call: async (request: Parameters<typeof fallback>[0]) => {
      if (request.method !== 'bots.items.owner.show') {
        return fallback(request)
      }
      if (++showCalls === 1) {
        await new Promise((resolve) => setTimeout(resolve, 600))
        return { ok: true, result: { item: liveItem('needs_you'), events: [] } }
      }
      return { ok: true, result: { item: liveItem('done'), events: [] } }
    }
  })
}

export const chipIgnoresLateRead = defineFixture({
  width: 680,
  store: { activeWorktreeId: chipWorkspace },
  setup: stubOverlappingReads,
  render,
  interact: async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
    emitBotsChangedWindowEvent('local', { botIds: [chipBot.id], kinds: ['items'] })
    await new Promise((resolve) => setTimeout(resolve, 900))
  }
})

let readCount = 0
function stubCountedReads(): void {
  readCount = 0
  stubBots([chipBot], undefined, {
    results: { 'bots.items.owner.show': { item: liveItem('done'), events: [] } },
    record: ({ method }) => {
      if (method === 'bots.items.owner.show') {
        readCount += 1
      }
    }
  })
}

const secondAsked: BotItemNoteView = { ...asked, noteId: 'asked-live-2' }
export const chipSharesReads = defineFixture({
  width: 680,
  store: { activeWorktreeId: chipWorkspace },
  setup: stubCountedReads,
  render: () => (
    <div className="bg-chat-pane p-4">
      <span data-orca-read-count>{readCount}</span>
      <NativeChatBotItemNoteRow note={asked} timestamp={at} />
      <NativeChatBotItemNoteRow note={secondAsked} timestamp={at} />
    </div>
  ),
  interact: async () => {
    await new Promise((resolve) => setTimeout(resolve, 200))
    const mounted = readCount
    emitBotsChangedWindowEvent('local', { botIds: [chipBot.id], kinds: ['items'] })
    await new Promise((resolve) => setTimeout(resolve, 200))
    const label = document.querySelector('[data-orca-read-count]')
    if (label) {
      label.textContent = `${mounted} then ${readCount}`
    }
  }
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
