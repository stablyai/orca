// @vitest-environment happy-dom

// A group's open item through the real member readers, merge, item detail and walk memory.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as BotCatalogModule from '@/lib/bot-catalog'
import { setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import type * as BotHostsModule from '@/lib/bot-hosts'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useAppStore } from '@/store'
import { ItemChip } from '@/components/native-chat/bot-items/NativeChatBotItemNoteRow'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotItem } from '../../../../shared/bots/bot-items'
import type { BotItemsListRead } from '../../../../shared/bots/bot-item-schema'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotGroupItemsPanel } from './BotGroupItemsPanel'
import { openBotItem, openBotItemNumber } from './items/bot-item-open'
import type * as BotItemsModule from './items/use-bot-items'

type Read = {
  read: BotItemsListRead | null
  state: 'loading' | 'ready' | 'failed'
  landed: boolean
}

const store = vi.hoisted(
  (): {
    reads: Map<string, Read>
    bots: Bot[]
    item: BotItem | null
    holdExactRead: Promise<void> | null
  } => ({ reads: new Map(), bots: [], item: null, holdExactRead: null })
)

const NOW = { needs: [], stoppedForSignIn: [], working: 0, needsYou: 0 }
const ACTIVITY = { runs: [] }
const FACES = { retain: () => () => {}, retryFailed: () => {} }
const NO_PAIRED_CLIENTS: never[] = []
const retry = (): void => {}

vi.mock('@/lib/bot-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof BotCatalogModule>()),
  useBots: () => store.bots,
  readBots: () => []
}))

function itemNotFound(): RuntimeRpcCallError {
  return new RuntimeRpcCallError({
    ok: false,
    id: 'synthetic',
    error: { code: 'not_found', message: 'No item on this bot.' }
  })
}

vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHostsModule>()),
  callBotRpc: async (
    { hostId }: Bot,
    method: string,
    { item, botId }: { item: string; botId?: string }
  ) => {
    const current = store.item ?? (hostId === 'local' ? localItem : pairedItem)
    if (
      method !== 'bots.items.owner.show' ||
      (store.item !== null && hostId !== 'local') ||
      (item !== current.uid && item !== String(current.number)) ||
      (botId && botId !== current.owner.botId)
    ) {
      throw itemNotFound()
    }
    if (!botId && item === current.uid && store.holdExactRead) {
      await store.holdExactRead
    }
    return { item: current, events: [] }
  }
}))
vi.mock('./items/use-bot-items', async (importOriginal) => {
  const { botRefKey: keyOf } = await import('@/lib/bot-hosts')
  const NO_CHAT = { read: null, failed: false, retry: () => {}, readMore: async () => null }
  return {
    ...(await importOriginal<typeof BotItemsModule>()),
    readMoreBotItems: async () => null,
    useBotChatItems: () => NO_CHAT,
    useBotItems: (bot: Bot) => {
      const kept = store.reads.get(keyOf(bot))
      return {
        read: kept?.read ?? null,
        state: kept?.state ?? 'loading',
        landed: kept?.landed ?? false,
        refreshFailed: false,
        retry
      }
    }
  }
})
vi.mock('./items/use-bot-items-seen-mark', () => ({
  useBotItemsSeenMark: (_bot: Bot, read: BotItemsListRead | null) => read?.seenEventId ?? null
}))
vi.mock('./use-bot-now', () => ({ useBotNow: () => NOW, useBotNeedsYouCount: () => 0 }))
vi.mock('./use-bot-activity', () => ({ useBotActivity: () => ACTIVITY }))
vi.mock('./use-paired-server-client-mentions', () => ({
  usePairedServerClientHosts: () => NO_PAIRED_CLIENTS,
  usePairedServerClientMentions: () => NO_PAIRED_CLIENTS
}))
vi.mock('./bot-automation-card', () => ({
  botAutomationCardRows: () => [],
  botNextRun: () => null
}))
vi.mock('./BotGroupPanelHeader', () => ({ BotGroupPanelHeader: () => null }))
vi.mock('./items/BotItemsFilter', () => ({
  BotItemsFilterButton: () => null,
  botItemChatName: () => 'chat'
}))
vi.mock('./items/BotItemsAllClear', () => ({ renderBotGroupItemsAllClear: () => null }))
vi.mock('./items/use-bot-item-back-focus', () => ({ useBotItemBackFocus: () => {} }))
vi.mock('@/components/right-sidebar/layout/right-sidebar-gutter-resize', () => ({
  useRightSidebarGutterResize: () => ({})
}))
vi.mock('./items/bot-group-face-pictures', async () => {
  const { createContext } = await import('react')
  return {
    BotGroupFacePicturesContext: createContext(null),
    useBotGroupFacePictures: () => FACES
  }
})
// These tests use the list only to open the selected row.
vi.mock('./items/BotItemsList', () => ({
  BotItemsList: ({
    groups,
    onOpen
  }: {
    groups: Record<string, BotItem[]>
    onOpen: (item: BotItem) => void
  }) =>
    Object.values(groups)
      .flat()
      .map((item) => (
        <button key={item.uid} type="button" onClick={() => onOpen(item)}>
          {item.title}
        </button>
      ))
}))
const local = makeTestBot({ id: 'a', name: 'Release bot', paused: true })
const successor = makeTestBot({ id: 'b', name: 'Docs bot', paused: true })
const paired = stampBotHost(
  'runtime:env-1',
  makeTestBot({ id: 'p', name: 'Paired bot', paused: true })
)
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

const localItem = makeTestBotItem(1, {
  status: 'planned',
  owner: { botId: 'a', name: 'Release bot' },
  chat: { kind: 'chat', id: 'room-a', title: 'Release crew' }
})
const pairedItem = makeTestBotItem(2, {
  status: 'planned',
  owner: { botId: 'p', name: 'Paired bot' },
  chat: { kind: 'chat', id: 'room-a', title: 'Release crew' }
})

const listOf = (items: BotItem[]): BotItemsListRead => ({ items, counts: {}, seenEventId: 'e1' })

function hosts(env1: 'live' | 'offline'): void {
  setBotHostListing({
    hosts: [
      { hostId: 'local', state: 'live' },
      { hostId: 'runtime:env-1', state: env1 }
    ],
    updateNeeded: []
  })
}

function read(bot: Bot, value: Read): void {
  store.reads.set(botRefKey(bot), value)
}
const landed = (items: BotItem[]): Read => ({ read: listOf(items), state: 'ready', landed: true })
// Kept from before the remount; its refresh can't reach an offline computer.
const kept = (items: BotItem[]): Read => ({ read: listOf(items), state: 'loading', landed: false })
// The read cache let it go: nothing to show until the computer answers.
const evicted: Read = { read: null, state: 'failed', landed: false }

// A fresh group per test: the walk keeps its open item by group for the app session.
let groups = 0
function makeGroup(): BotGroup {
  return {
    id: `restore-${++groups}`,
    name: 'Release crew',
    hostId: 'local',
    revision: 1,
    createdAt: 1,
    folder: 'release-crew',
    folderWorkspaceId: 'workspace',
    replyMode: { kind: 'mentions' },
    members: [{ botId: 'a', sessionId: 'room-a' }],
    remoteMembers: [remote]
  }
}

function mount(group: BotGroup): void {
  render(<BotGroupItemsPanel group={group} />, { wrapper: TooltipProvider })
}

/** Opens a row, then unmounts as a workspace switch does; the walk keeps the item. */
function openThenLeave(group: BotGroup, title: string): void {
  mount(group)
  fireEvent.click(screen.getByText(title))
  expect(pane()).toBeTruthy()
  cleanup()
}

const pane = (): HTMLElement | null => document.querySelector('[data-bot-item-pane]')
const ownerNamed = (name: string): HTMLElement =>
  within(screen.getByRole('button', { name: 'Home' }).parentElement!).getByText(name)
const listDisabled = (): boolean | undefined =>
  document.querySelector<HTMLFieldSetElement>('fieldset')?.disabled

beforeEach(() => {
  store.reads.clear()
  store.item = null
  store.holdExactRead = null
  store.bots = [paired, local]
  hosts('live')
  read(local, landed([localItem]))
  read(paired, landed([pairedItem]))
})

afterEach(cleanup)

it('prefers the loaded exact owner when the open route still names a former member-owner', async () => {
  const group = makeGroup()
  group.members.push({ botId: 'b', sessionId: 'room-b' })
  store.bots = [local, successor, paired]
  store.item = { ...localItem, owner: { botId: 'b', name: 'Docs bot' } }
  read(local, landed([]))
  read(successor, landed([store.item]))
  mount(group)
  await act(async () => openBotItem(group, localItem.uid, { owner: local }))
  expect(ownerNamed('Docs bot')).toBeTruthy()
})

it('opens an unloaded item from its chat chip while another computer has no item list', async () => {
  const group = makeGroup()
  const item = makeTestBotItem(3, {
    title: 'An older closed item',
    status: 'done',
    owner: localItem.owner
  })
  store.item = item
  read(paired, evicted)
  publishBotGroups([group])
  useAppStore.setState({
    activeWorktreeId: folderWorkspaceKey(group.folderWorkspaceId),
    activeWorkspaceExecutionHostId: group.hostId
  })
  render(
    <>
      <ItemChip item={item} ownerBotId={local.id} />
      <BotGroupItemsPanel group={group} />
    </>,
    { wrapper: TooltipProvider }
  )
  fireEvent.click(screen.getByRole('button', { name: /An older closed item/ }))
  expect(await screen.findByRole('heading', { name: /An older closed item/ })).toBeTruthy()
})

it('keeps the detail open when an item-number link’s verified owner changes', async () => {
  const group = makeGroup()
  group.members.push({ botId: 'b', sessionId: 'room-b' })
  store.bots = [local, successor, paired]
  store.item = localItem
  read(successor, landed([]))
  mount(group)
  await act(async () => {
    await openBotItemNumber({ bot: group, group: true }, localItem.number, () => false)
  })
  expect(screen.getByRole('heading', { name: new RegExp(localItem.title) })).toBeTruthy()
  expect(ownerNamed('Release bot')).toBeTruthy()
  const exactRead = Promise.withResolvers<void>()
  store.holdExactRead = exactRead.promise
  await act(async () => {
    // The new owner is verified on the host even before either member's list refreshes.
    store.item = { ...localItem, title: 'Reassigned item', owner: { botId: 'b', name: 'Docs bot' } }
    emitBotsChangedWindowEvent('local', {
      botIds: ['a', 'b'],
      kinds: ['items'],
      itemUids: { a: [localItem.uid], b: [localItem.uid] }
    })
  })
  expect(screen.getByRole('heading', { name: new RegExp(localItem.title) })).toBeTruthy()
  expect(screen.queryByText('This item was deleted.')).toBeNull()
  await act(async () => exactRead.resolve())
  expect(screen.getByRole('heading', { name: /Reassigned item/ })).toBeTruthy()
  expect(ownerNamed('Docs bot')).toBeTruthy()
  expect(screen.queryByText('This item was deleted.')).toBeNull()
})

it('reopens a paired member’s item from its kept list while its computer is offline', () => {
  const group = makeGroup()
  openThenLeave(group, pairedItem.title)
  hosts('offline')
  read(paired, kept([pairedItem]))
  mount(group)
  expect(ownerNamed('Paired bot')).toBeTruthy()
  expect(listDisabled()).toBe(true)
})

it('closes it when its list was let go, and leaves the local members’ list usable', async () => {
  const group = makeGroup()
  openThenLeave(group, pairedItem.title)
  hosts('offline')
  read(paired, evicted)
  mount(group)
  // The offline member can't say the item is its own, so it isn't held: the list is the local one.
  await waitFor(() => expect(listDisabled()).toBe(false))
  expect(pane()).toBeNull()
  fireEvent.click(screen.getByText(localItem.title))
  expect(ownerNamed('Release bot')).toBeTruthy()
  expect(listDisabled()).toBe(false)
})
