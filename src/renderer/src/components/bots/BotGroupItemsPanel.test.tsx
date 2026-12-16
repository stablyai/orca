// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { TooltipProvider } from '@/components/ui/tooltip'
import { setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { useAppStore } from '@/store'
import {
  ItemChip,
  NativeChatBotItemNoteRow
} from '@/components/native-chat/bot-items/NativeChatBotItemNoteRow'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botItemInChats, type BotItemFilter } from '../../../../shared/bots/bot-item-groups'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import { BotGroupItemsPanel } from './BotGroupItemsPanel'

const group: BotGroup = {
  id: 'group',
  name: 'Release crew',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'release-crew',
  folderWorkspaceId: 'workspace',
  replyMode: { kind: 'mentions' },
  members: [
    { botId: 'a', sessionId: 'room-a' },
    { botId: 'b', sessionId: 'room-b' }
  ]
}
const planned = makeTestBotItem(1, {
  status: 'planned',
  owner: { botId: 'a', name: 'Release bot' },
  chat: { kind: 'chat', id: 'room-a', title: 'Release crew' }
})
const first = { id: 'a', name: 'Release bot', hostId: 'local', avatar: null, paused: true }
const second = { ...first, id: 'b', name: 'Docs bot' }
let members = [first, second]
let outside = 0
let capturedMembers: readonly { id: string; hostId: string }[] = []
let mockedGroups: BotGroup[] = []
let mockedItems: (typeof planned)[] = [planned]
let itemsLanded = true
let back: () => void
let paneBot: { id: string } | null = null
// A function read keeps TS from narrowing paneBot after the test resets it.
const currentPaneBot = (): { id: string } | null => paneBot

let callBotRpcImpl: (
  host: { hostId: string },
  method: string,
  params: unknown
) => Promise<unknown> = async () => null

vi.mock('@/lib/bot-hosts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    callBotRpc: (host: { hostId: string }, method: string, params: unknown) =>
      callBotRpcImpl(host, method, params)
  }
})
vi.mock('@/lib/bot-catalog', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    useBots: () => members,
    readBots: () => []
  }
})
vi.mock('@/lib/bot-group-list', () => ({ useBotGroups: () => mockedGroups }))
vi.mock('./BotGroupPanelHeader', () => ({
  BotGroupPanelHeader: ({ filter }: { filter: React.ReactNode }) => (
    <div data-testid="header-filter">{filter}</div>
  )
}))
vi.mock('./items/BotItemPane', () => ({
  BotItemPane: ({ bot, onBack }: { bot: { id: string }; onBack: () => void }) => {
    back = onBack
    paneBot = bot
    return null
  }
}))
vi.mock('./use-bot-group-items', () => ({
  useBotGroupItems: (
    shown: typeof capturedMembers,
    _filter: BotItemFilter,
    _now: number,
    chatIdsOf?: (bot: { id: string; hostId: string }) => readonly string[] | null
  ) => {
    capturedMembers = shown
    const chats = chatIdsOf ? chatIdsOf(first) : null
    const visible =
      chats === null ? mockedItems : mockedItems.filter((item) => botItemInChats(item, chats))
    return {
      ready: true,
      itemsLanded,
      offline: false,
      reads: [],
      outside,
      needsYou: outside,
      working: 0,
      needs: [],
      stoppedForSignIn: [],
      shown: visible,
      openCounts: new Map(),
      itemOf: () => null,
      needBot: () => first,
      needChatOf: () => ({ chatId: null, chat: null }),
      botOf: () => first,
      // The planned row is the paired member's while it's read; older closed items aren't loaded.
      ownerOfUid: (uid: string) => {
        const bot = shown.find((bot) => bot.id === 'p')
        return uid === planned.uid && bot ? { bot, item: planned } : null
      },
      seenOf: () => 'e10',
      list: {
        groups: {
          needs_you: visible.filter((item) => item.status === 'needs_you'),
          working: [],
          waiting: [],
          planned: visible.filter((item) => item.status === 'planned'),
          snoozed: [],
          stale: [],
          closed: []
        },
        closedTotal: 0,
        loadMoreClosed: null,
        closedEnded: true
      }
    }
  }
}))

afterEach(() => {
  itemsLanded = true
  mockedGroups = []
  mockedItems = [planned]
  cleanup()
})

it('shows the all-clear with group name when one member resumes in an otherwise idle group', () => {
  members = [first, second]
  outside = 0
  const panel = render(<BotGroupItemsPanel group={group} />, { wrapper: TooltipProvider })
  expect(screen.queryByRole('status')).toBeNull()
  members = [first, { ...second, paused: false }]
  panel.rerender(<BotGroupItemsPanel group={group} />)
  expect(screen.getByRole('status').textContent).toBe('Nothing needs you in Release crew')
})

it('hides rows from another group under group scope and labels them under Everywhere', () => {
  members = [first, second]
  const harbor: BotGroup = {
    ...group,
    id: 'harbor',
    name: 'Harbor',
    members: [
      { botId: 'a', sessionId: 'room-harbor-a' },
      { botId: 'b', sessionId: 'room-harbor-b' }
    ]
  }
  const cinder: BotGroup = {
    ...group,
    id: 'cinder',
    name: 'Cinder',
    members: [{ botId: 'a', sessionId: 'room-cinder-a' }]
  }
  const cinderItem = makeTestBotItem(9, {
    status: 'needs_you',
    title: 'Pick retention window for Cinder logs',
    owner: { botId: 'a', name: 'Release bot' },
    chat: { kind: 'chat', id: 'room-cinder-a', title: 'Cinder' }
  })
  mockedGroups = [harbor, cinder]
  mockedItems = [cinderItem]

  render(<BotGroupItemsPanel group={harbor} />, { wrapper: TooltipProvider })
  expect(screen.queryByText('Pick retention window for Cinder logs')).toBeNull()
  expect(screen.queryByText('Cinder')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Show everywhere' }))
  expect(screen.getByText('Pick retention window for Cinder logs')).toBeTruthy()
  expect(screen.getByText('Cinder')).toBeTruthy()
})

const paired = { ...first, id: 'p', name: 'Paired bot', hostId: 'runtime:env-1' }
const remote = {
  environmentId: 'env-1',
  botId: 'p',
  chatSessionId: 'chat-p',
  computer: 'Studio',
  joinedAfter: 0,
  name: 'Paired bot',
  avatar: null,
  agent: 'claude' as const
}

function pairedHost(state: 'live' | 'offline'): void {
  setBotHostListing({
    hosts: [
      { hostId: 'local', state: 'live' },
      { hostId: 'runtime:env-1', state },
      { hostId: 'runtime:env-2', state: 'live' }
    ],
    updateNeeded: []
  })
}

function shownMembers(): string[] {
  render(<BotGroupItemsPanel group={{ ...group, remoteMembers: [remote] }} />, {
    wrapper: TooltipProvider
  })
  return capturedMembers.map(({ id, hostId }) => `${hostId}/${id}`)
}

it('reads the members on paired computers too', () => {
  pairedHost('live')
  members = [{ ...second, hostId: 'runtime:env-2' }, paired, first, second]
  expect(shownMembers()).toEqual(['local/a', 'local/b', 'runtime:env-1/p'])
})

it('leaves out a member whose paired computer is offline', () => {
  pairedHost('offline')
  members = [paired, first, second]
  expect(shownMembers()).toEqual(['local/a', 'local/b'])
})

it("keeps an open paired member's item up while its computer is offline", () => {
  pairedHost('live')
  members = [paired, first, second]
  render(<BotGroupItemsPanel group={{ ...group, remoteMembers: [remote] }} />, {
    wrapper: TooltipProvider
  })
  fireEvent.click(screen.getByRole('button', { name: /Planned/ }))
  fireEvent.click(screen.getByText(planned.title))
  expect(paneBot?.id).toBe('p')
  paneBot = null
  act(() => pairedHost('offline'))
  expect(currentPaneBot()?.id).toBe('p')
  expect(capturedMembers.map(({ id }) => id)).toContain('p')
})

it("opens a group chat's item chip on the owning member's item", () => {
  pairedHost('live')
  members = [paired, first, second]
  // Its own id keeps an earlier test's open item, held per walk key, out of this panel.
  const room = { ...group, id: 'room', remoteMembers: [remote] }
  publishBotGroups([room])
  useAppStore.setState({ activeWorktreeId: folderWorkspaceKey(group.folderWorkspaceId) })
  paneBot = null
  render(
    <>
      <ItemChip item={{ uid: planned.uid, number: 1, title: 'Chip', status: 'planned' }} />
      <BotGroupItemsPanel group={room} />
    </>,
    { wrapper: TooltipProvider }
  )
  expect(currentPaneBot()).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Chip/ }))
  expect(currentPaneBot()?.id).toBe('p')
})

it('opens an older closed item outside loaded pages using the note owner without dropping back to the list', () => {
  pairedHost('live')
  members = [paired, first, second]
  const room = { ...group, id: 'room-closed-chip', remoteMembers: [remote] }
  publishBotGroups([room])
  useAppStore.setState({ activeWorktreeId: folderWorkspaceKey(group.folderWorkspaceId) })
  paneBot = null
  render(
    <>
      <NativeChatBotItemNoteRow
        note={{
          noteId: 'old-closed',
          by: 'bot',
          owner: { botId: 'b', name: 'Docs bot' },
          entries: [
            {
              uid: 'older-closed-uid',
              number: 99,
              title: 'Older closed item',
              status: 'done',
              event: 'made'
            }
          ]
        }}
      />
      <BotGroupItemsPanel group={room} />
    </>,
    { wrapper: TooltipProvider }
  )
  expect(currentPaneBot()).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Older closed item/ }))
  expect(currentPaneBot()?.id).toBe('b')
})

it('resolves an unowned closed item via on-demand RPC in parallel without blocking on a hanging remote host', async () => {
  pairedHost('live')
  members = [paired, first, second]
  const room = { ...group, id: 'room-rpc-resolve', remoteMembers: [remote] }
  publishBotGroups([room])
  useAppStore.setState({ activeWorktreeId: folderWorkspaceKey(group.folderWorkspaceId) })
  paneBot = null
  callBotRpcImpl = (host) =>
    host.hostId === 'runtime:env-1'
      ? new Promise(() => {})
      : Promise.resolve({
          item: makeTestBotItem(88, {
            uid: 'rpc-resolved-uid',
            status: 'done',
            owner: { botId: 'b', name: 'Docs bot' }
          })
        })
  render(
    <>
      <ItemChip
        item={{ uid: 'rpc-resolved-uid', number: 88, title: 'RPC closed item', status: 'done' }}
      />
      <BotGroupItemsPanel group={room} />
    </>,
    { wrapper: TooltipProvider }
  )
  fireEvent.click(screen.getByRole('button', { name: /RPC closed item/ }))
  await waitFor(() => expect(currentPaneBot()?.id).toBe('b'))
})

it('falls back to the group list when on-demand RPC finds no owning member', async () => {
  pairedHost('live')
  members = [first, second]
  const room = { ...group, id: 'room-rpc-missing' }
  publishBotGroups([room])
  useAppStore.setState({ activeWorktreeId: folderWorkspaceKey(group.folderWorkspaceId) })
  paneBot = null
  callBotRpcImpl = async () => {
    throw new RuntimeRpcCallError({
      id: 'show',
      ok: false,
      error: { code: 'not_found', message: 'Missing item' }
    })
  }
  render(
    <>
      <ItemChip item={{ uid: 'missing-uid', number: 77, title: 'Missing item', status: 'done' }} />
      <BotGroupItemsPanel group={room} />
    </>,
    { wrapper: TooltipProvider }
  )
  fireEvent.click(screen.getByRole('button', { name: /Missing item/ }))
  await waitFor(() => expect(screen.getByRole('button', { name: /Planned/ })).toBeTruthy())
  expect(currentPaneBot()).toBeNull()
})

it('preserves selection and leaves focus alone when a pending Back read lands after interaction', () => {
  members = [first, second]
  const room = { ...group, id: 'back-interaction' }
  mockedItems = [planned, { ...planned, uid: 'uid-2', number: 2, title: 'Second' }]
  const panel = render(<BotGroupItemsPanel group={room} />, { wrapper: TooltipProvider })
  fireEvent.click(screen.getByRole('button', { name: /Planned/ }))
  fireEvent.click(screen.getByText(planned.title))
  itemsLanded = false
  act(() => back())
  const check = screen.getByRole('checkbox', { name: 'Select Second' })
  check.focus()
  fireEvent.click(check)
  itemsLanded = true
  panel.rerender(<BotGroupItemsPanel group={room} />)
  expect(document.activeElement).toBe(check)
  expect(check.getAttribute('aria-checked')).toBe('true')
  expect(check.isConnected).toBe(true)
})

it('retries a restored walk after a failed lookup and ignores a departed owner hint', async () => {
  members = [first, second]
  const room = { ...group, id: 'unlisted-transfer' }
  const panel = render(<BotGroupItemsPanel group={room} />, { wrapper: TooltipProvider })
  fireEvent.click(screen.getByRole('button', { name: /Planned/ }))
  fireEvent.click(screen.getByText(planned.title))
  expect(currentPaneBot()?.id).toBe('a')
  paneBot = null
  members = [second]
  mockedItems = []
  callBotRpcImpl = async () => {
    throw new Error('lost connection')
  }
  panel.rerender(<BotGroupItemsPanel group={room} />)
  await screen.findByRole('alert')
  cleanup()
  render(<BotGroupItemsPanel group={room} />, { wrapper: TooltipProvider })
  const retry = await screen.findByRole('button', { name: 'Retry' })
  callBotRpcImpl = async () => ({
    item: { ...planned, version: 2, owner: { botId: 'b', name: 'Docs bot' } },
    events: []
  })
  fireEvent.click(retry)
  await waitFor(() => expect(currentPaneBot()?.id).toBe('b'))
})
