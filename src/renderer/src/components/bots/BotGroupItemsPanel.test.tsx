// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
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
import type { BotItemFilter } from '../../../../shared/bots/bot-item-groups'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import { findBotGroupMemberRef } from './bot-group-members-dialog-roster'
import { BotGroupItemsPanel } from './BotGroupItemsPanel'
import { openBotItemNumber } from './items/bot-item-open'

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
let capturedFilter: BotItemFilter | undefined
let capturedMembers: readonly { id: string; hostId: string }[] = []
let paneBot: { id: string; hostId: string } | null = null
// A function read keeps TS from narrowing paneBot after the test resets it.
const currentPaneBot = (): { id: string; hostId: string } | null => paneBot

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
vi.mock('./BotGroupPanelHeader', () => ({ BotGroupPanelHeader: () => null }))
vi.mock('./items/BotItemPane', () => ({
  BotItemPane: ({ bot }: { bot: { id: string; hostId: string } }) => {
    paneBot = bot
    return null
  }
}))
vi.mock('./use-bot-group-items', () => ({
  useBotGroupItems: (shown: typeof capturedMembers, filter: BotItemFilter) => {
    capturedMembers = shown
    capturedFilter = filter
    return {
      ready: true,
      offline: false,
      reads: [],
      outside,
      needsYou: outside,
      working: 0,
      needs: [],
      stoppedForSignIn: [],
      shown: [planned],
      openCounts: new Map(),
      botOf: () => first,
      // The planned row is the paired member's while it's read; older closed items aren't loaded.
      botOfUid: (uid: string) =>
        uid === planned.uid ? (shown.find((bot) => bot.id === 'p') ?? null) : null,
      seenOf: () => 'e10',
      list: {
        groups: {
          needs_you: [],
          working: [],
          waiting: [],
          planned: [planned],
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

afterEach(cleanup)

it('shows the all-clear when one member resumes in an otherwise idle group', () => {
  members = [first, second]
  outside = 0
  const panel = render(<BotGroupItemsPanel group={group} />, { wrapper: TooltipProvider })
  expect(screen.queryByRole('status')).toBeNull()
  members = [first, { ...second, paused: false }]
  panel.rerender(<BotGroupItemsPanel group={group} />)
  expect(screen.getByRole('status')).toBeTruthy()
})

it('reads all member work by default', () => {
  render(<BotGroupItemsPanel group={group} />, { wrapper: TooltipProvider })
  expect(capturedFilter?.chatIds).toBeNull()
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

it('uses a note owner only when the group roster identifies one host for that bot id', () => {
  const room = { ...group, remoteMembers: [remote] }
  expect(findBotGroupMemberRef(room, 'p')).toEqual({ hostId: 'runtime:env-1', id: 'p' })
  expect(
    findBotGroupMemberRef(
      { ...room, members: [...room.members, { botId: 'p', sessionId: 'p-local' }] },
      'p'
    )
  ).toBeNull()
})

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

it('queries the note owner’s host for an older item outside the loaded pages', async () => {
  pairedHost('live')
  members = [paired, first, second]
  const room = { ...group, id: 'room-closed-chip', remoteMembers: [remote] }
  publishBotGroups([room])
  useAppStore.setState({ activeWorktreeId: folderWorkspaceKey(group.folderWorkspaceId) })
  callBotRpcImpl = async (host, _method, params) =>
    host.hostId === 'local' &&
    params &&
    typeof params === 'object' &&
    'item' in params &&
    params.item === 'older-closed-uid'
      ? {
          item: makeTestBotItem(99, {
            uid: 'older-closed-uid',
            owner: { botId: 'b', name: 'Docs bot' }
          })
        }
      : null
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
  await waitFor(() => expect(currentPaneBot()?.id).toBe('b'))
})

it('keeps the item-number lookup’s host when two members share the returned bot ID', async () => {
  pairedHost('live')
  members = [paired, { ...first, id: 'p' }, second]
  const room = {
    ...group,
    id: 'room-number',
    members: [{ botId: 'p', sessionId: 'local-p' }],
    remoteMembers: [remote]
  }
  paneBot = null
  callBotRpcImpl = async (host) =>
    host.hostId === 'local'
      ? {
          item: makeTestBotItem(99, { uid: 'number-uid', owner: { botId: 'p', name: 'Local bot' } })
        }
      : null
  render(<BotGroupItemsPanel group={room} />, { wrapper: TooltipProvider })
  await act(async () => {
    await expect(openBotItemNumber({ bot: room, group: true }, 99, () => false)).resolves.toBe(
      'opened'
    )
  })
  expect(currentPaneBot()?.hostId).toBe('local')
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
  callBotRpcImpl = async () => null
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
