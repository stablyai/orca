import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botItemAskText } from '../../../../src/shared/bots/bot-item-ask'
import type { BotItem, BotItemEvent } from '../../../../src/shared/bots/bot-items'
import { makeTestBotItem } from '../../../../src/shared/bots/bot-item.test-fixture'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { BotItemWriteOutcome } from './bot-item-operations'
import { usePhoneBotItemPendingComments } from './use-phone-bot-item-pending-comments'
import { usePhoneBotItemView, type PhoneBotItemView } from './use-phone-bot-item-view'

const host = vi.hoisted(() => ({ readBotItem: vi.fn(), commentOnBotItem: vi.fn() }))
vi.mock('./bot-item-operations', () => ({
  readBotItem: host.readBotItem,
  commentOnBotItem: host.commentOnBotItem
}))
vi.mock('../../worktree/execution-hosts/use-route-capability', () => ({
  useRouteCapability: () => true
}))
vi.mock('./use-bot-item-moves', () => ({ botItemWriteFailure: () => 'refused' }))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))

const UID = 'uid-1'
const KEY = `host\0bot-a\0${UID}`
// Never reached: the item's reads and comments go through the mocked operations.
const client: RpcClient = {
  sendRequest: () => new Promise(() => {}),
  subscribe: () => () => {},
  updateTerminalSubscriptionViewport: () => {},
  getState: () => 'connected',
  getReconnectAttempt: () => 0,
  getLastConnectedAt: () => null,
  getLastInboundAt: () => null,
  onStateChange: () => () => {},
  notifyForeground: () => {},
  close: () => {}
}

function askEvent(id: string, prompt: string): BotItemEvent {
  const ask = { questions: [{ prompt, options: [{ label: 'Yes' }, { label: 'No' }] }] }
  return {
    id,
    kind: 'commented',
    actor: { kind: 'bot', botId: 'bot-a', chatId: 'chat-home' },
    data: { text: botItemAskText(ask), ask },
    at: 1
  }
}

// The item as its host has it now; a read returns it.
let item: BotItem
let events: BotItemEvent[]
function hostAsks(ask: BotItemEvent): void {
  events = [...events, ask]
  item = makeTestBotItem(1, { status: 'needs_you', waitingAsk: ask.id, lastEventId: ask.id })
}

let refuse: ((outcome: BotItemWriteOutcome) => void) | null = null
let view: PhoneBotItemView
let send: ReturnType<typeof usePhoneBotItemPendingComments>['send']
let tree: ReactTestRenderer | null = null

beforeEach(() => {
  vi.clearAllMocks()
  events = []
  host.readBotItem.mockImplementation(
    async (_client: unknown, _uid: string, page: { after?: string }) => {
      const after = page.after ? Number(page.after.slice(1)) : -1
      return {
        kind: 'read',
        value: { item, events: events.filter(({ id }) => Number(id.slice(1)) >= after) }
      }
    }
  )
  host.commentOnBotItem.mockImplementation(
    () =>
      new Promise<BotItemWriteOutcome>((resolve) => {
        refuse = resolve
      })
  )
})
afterEach(() => {
  const shown = tree
  tree = null
  if (shown) {
    act(() => shown.unmount())
  }
})

// The item's page as MobileBotItemPage holds it: its view and its sent comments.
function Page() {
  view = usePhoneBotItemView({ client, itemKey: KEY, uid: UID, reads: 0 })
  send = usePhoneBotItemPendingComments({
    client,
    key: KEY,
    uid: UID,
    events: view.events,
    hostName: 'Mac',
    showToast: () => {},
    draftKey: `host\0${UID}`
  }).send
  return null
}

async function openPage(): Promise<ReactTestRenderer> {
  let page: ReactTestRenderer | null = null
  await act(async () => {
    page = create(createElement(Page))
  })
  return page!
}

it('reads the later ask into the page open now when a reply sent from a closed one is refused', async () => {
  hostAsks(askEvent('e2', 'Merge PR #22?'))
  const first = await openPage()
  expect(view.item?.waitingAsk).toBe('e2')
  await act(async () => send('Yes', [], 'e2', 'e2'))
  expect(host.commentOnBotItem).toHaveBeenCalledTimes(1)
  // Back, then the item again (a new page: it is keyed by uid); then the agent asks again, its change
  // notice not here yet.
  act(() => first.unmount())
  tree = await openPage()
  expect(view.item?.waitingAsk).toBe('e2')
  hostAsks(askEvent('e3', 'Merge PR #22 and #23?'))
  const readsBefore = host.readBotItem.mock.calls.length
  await act(async () => refuse!({ kind: 'refused', message: 'changed', code: 'item_changed' }))
  expect(host.readBotItem.mock.calls.length).toBe(readsBefore + 1)
  expect(view.item?.waitingAsk).toBe('e3')
  expect(view.events.map(({ id }) => id)).toEqual(['e2', 'e3'])
  expect(host.commentOnBotItem).toHaveBeenCalledTimes(1)
})
