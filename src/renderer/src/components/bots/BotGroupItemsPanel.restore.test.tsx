// @vitest-environment happy-dom

// A group's open item reopened as the panel remounts, through the real member readers, merge and walk
// memory. Only each member's item read is faked: a kept list is the read cache's hit, a missing one its
// eviction, and the host listing says which computers are online.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type * as BotHostsModule from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotItem } from '../../../../shared/bots/bot-items'
import type { BotItemsListRead } from '../../../../shared/bots/bot-item-schema'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import { BotGroupItemsPanel } from './BotGroupItemsPanel'
import { openBotItem } from './items/bot-item-open'
import { OPEN_BOT_ITEM_STORAGE_KEY, type BotItemRestoreResult } from './items/use-bot-item-walk'

type Read = {
  read: BotItemsListRead | null
  state: 'loading' | 'ready' | 'failed'
  landed: boolean
}

const store = vi.hoisted(() => {
  const reads = new Map<string, Read>()
  const bots: unknown[] = []
  const callBotRpc = vi.fn<(...args: unknown[]) => Promise<null>>(async () => null)
  let onColdOutcome: ((result: BotItemRestoreResult) => void) | undefined
  return {
    reads,
    bots,
    callBotRpc,
    setOnColdOutcome: (fn: ((result: BotItemRestoreResult) => void) | undefined) => {
      onColdOutcome = fn
    },
    getOnColdOutcome: () => onColdOutcome
  }
})

const NOW = { needs: [], ownNeeds: [], stoppedForSignIn: [], working: 0, needsYou: 0 }
const ACTIVITY = { workers: [], inProgress: [], runs: [] }
const FACES = { retain: () => () => {}, retryFailed: () => {} }
const retry = (): void => {}

vi.mock('@/lib/bot-catalog', () => ({ useBots: () => store.bots }))
// An item no read holds is asked of each member's computer before it closes; none of them names an owner.
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHostsModule>()),
  callBotRpc: (...args: unknown[]) => store.callBotRpc(...args)
}))
vi.mock('./items/use-bot-items', async () => {
  const { botRefKey: keyOf } = await import('@/lib/bot-hosts')
  return {
    KEPT_ITEM_LISTS: 20,
    readMoreBotItems: async () => null,
    useBotChatItems: (bot: BotRef, chatIds: readonly string[] | null) => {
      if (chatIds !== null && chatIds.length === 0) {
        return {
          read: { items: [], counts: {}, seenEventId: 'e0' },
          failed: false,
          landed: true,
          retry,
          readMore: async () => null
        }
      }
      const kept = store.reads.get(keyOf(bot))
      return {
        read: kept?.read ?? null,
        failed: kept?.state === 'failed',
        landed: kept?.landed ?? false,
        retry,
        readMore: async () => null
      }
    },
    useBotItems: (bot: Bot | null) => {
      const kept = bot ? store.reads.get(keyOf(bot)) : undefined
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
vi.mock('./use-bot-chat-tree', () => ({
  useBotChatTree: () => ({ chats: [], state: 'ready', refreshFailed: false, landed: true, retry })
}))
vi.mock('@/lib/bot-own-work', () => ({
  useBotOthersWorkScope: () => ({
    hasChat: () => false,
    hasPane: () => false,
    hasDispatch: () => false,
    hasAutomation: () => false,
    hasWorkspace: () => false
  })
}))
vi.mock('@/lib/bot-group-list', () => ({ useBotGroups: () => [] }))
vi.mock('./items/use-bot-items-seen-mark', () => ({
  useBotItemsSeenMark: (_bot: Bot, read: BotItemsListRead | null) => read?.seenEventId ?? null
}))
vi.mock('./use-bot-now', () => ({ useBotNow: () => NOW, useBotNeedsYouCount: () => 0 }))
vi.mock('./use-bot-activity', () => ({ useBotActivity: () => ACTIVITY }))
vi.mock('./bot-automation-card', () => ({
  botAutomationCardRows: () => [],
  botNextRun: () => null
}))
vi.mock('./BotGroupPanelHeader', () => ({
  BotGroupPanelHeader: ({ filter }: { filter: React.ReactNode }) => filter
}))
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
// Each listed row opens its item; the pane says whose it is and exposes cold-restore phase.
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
vi.mock('./items/BotItemPane', async () => {
  const { useContext } = await import('react')
  const { BotItemRoomContext } = await import('./items/bot-item-link-context')
  return {
    BotItemPane: ({
      bot,
      offline,
      walk,
      onColdRestoreOutcome
    }: {
      bot: Bot
      offline: boolean
      walk: { coldPhase?: string | null }
      onColdRestoreOutcome?: (result: BotItemRestoreResult) => void
    }) => {
      store.setOnColdOutcome(onColdRestoreOutcome)
      return (
        <div
          data-testid="pane"
          data-bot={bot.id}
          data-offline={String(offline)}
          data-cold-phase={walk.coldPhase ?? ''}
          data-room={useContext(BotItemRoomContext)?.id}
        />
      )
    }
  }
})

// Only what the panel and its readers read of a bot.
type TestBot = BotRef & { name: string; avatar: null; paused: boolean }
const local: TestBot = { id: 'a', name: 'Release bot', hostId: 'local', avatar: null, paused: true }
const localB: TestBot = { ...local, id: 'b', name: 'Docs bot' }
const paired: TestBot = { ...local, id: 'p', name: 'Paired bot', hostId: 'runtime:env-1' }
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

function read(bot: TestBot, value: Read): void {
  store.reads.set(botRefKey(bot), value)
}
const landed = (items: BotItem[]): Read => ({ read: listOf(items), state: 'ready', landed: true })
// Kept from before the remount; its refresh can't reach an offline computer.
const kept = (items: BotItem[]): Read => ({ read: listOf(items), state: 'loading', landed: false })
// The read cache let it go: nothing to show until the computer answers.
const evicted: Read = { read: null, state: 'failed', landed: false }

// A fresh group per test: the walk keeps its open item by group for the app session.
let groups = 0
function makeGroup(extraMembers: BotGroup['members'] = []): BotGroup {
  return {
    id: `restore-${++groups}`,
    name: 'Release crew',
    hostId: 'local',
    revision: 1,
    createdAt: 1,
    folder: 'release-crew',
    folderWorkspaceId: 'workspace',
    replyMode: { kind: 'mentions' },
    members: [{ botId: 'a', sessionId: 'room-a' }, ...extraMembers],
    remoteMembers: [remote]
  }
}

function seedSavedGroupItem(group: BotGroup, uid: string, owner: BotRef): void {
  localStorage.setItem(
    OPEN_BOT_ITEM_STORAGE_KEY,
    JSON.stringify({ [`group:${botRefKey(group)}`]: { uid, ownerKey: botRefKey(owner) } })
  )
}

function mount(group: BotGroup): void {
  render(<BotGroupItemsPanel group={group} />)
}

/** Opens a row, then unmounts as a workspace switch does; the walk keeps the item. */
async function openThenLeave(group: BotGroup, title: string): Promise<void> {
  mount(group)
  fireEvent.click(await screen.findByText(title))
  expect(screen.getByTestId('pane')).toBeTruthy()
  cleanup()
}

const pane = (): HTMLElement | null => screen.queryByTestId('pane')
const listDisabled = (): boolean | undefined =>
  document.querySelector<HTMLFieldSetElement>('fieldset')?.disabled

const telemetryTrack = vi.fn(async () => true)

beforeEach(() => {
  store.reads.clear()
  store.bots = [paired, local, localB]
  store.callBotRpc.mockClear()
  store.setOnColdOutcome(undefined)
  telemetryTrack.mockClear()
  vi.stubGlobal('api', { telemetryTrack })
  localStorage.clear()
  hosts('live')
  read(local, landed([localItem]))
  read(localB, landed([]))
  read(paired, landed([pairedItem]))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('reopens a paired member’s item from its kept list while its computer is offline', async () => {
  const group = makeGroup()
  await openThenLeave(group, pairedItem.title)
  hosts('offline')
  read(paired, kept([pairedItem]))
  mount(group)
  await waitFor(() => expect(pane()?.dataset.bot).toBe('p'))
  expect(pane()?.dataset.offline).toBe('true')
})

it('closes it when its list was let go, and leaves the local members’ list usable', async () => {
  const group = makeGroup()
  await openThenLeave(group, pairedItem.title)
  hosts('offline')
  read(paired, evicted)
  mount(group)
  // The offline member can't say the item is its own, so it isn't held: the list is the local one.
  const localRow = await screen.findByText(localItem.title)
  expect(listDisabled()).toBe(false)
  expect(pane()).toBeNull()
  fireEvent.click(localRow)
  expect(pane()?.dataset.bot).toBe('a')
  expect(pane()?.dataset.offline).toBe('false')
  // Its files open beside the room, not in the member's own chat.
  expect(pane()?.dataset.room).toBe(group.id)
})

it('preserves another window’s newer selection when the paired owner becomes unavailable', async () => {
  const group = makeGroup()
  await openThenLeave(group, pairedItem.title)
  expect(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY)).toContain(pairedItem.uid)
  seedSavedGroupItem(group, localItem.uid, local)
  const newer = localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY)

  hosts('offline')
  read(paired, evicted)
  await act(async () => mount(group))
  expect(pane()).toBeNull()
  expect(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY)).toBe(newer)
})

it('cold-restores an off-page group item across mid-load remount and same-host reassignment without all-host fan-out', async () => {
  const group = makeGroup([{ botId: 'b', sessionId: 'room-b' }])
  seedSavedGroupItem(group, localItem.uid, local)
  // Same-host reassignment A -> B already visible in B's list while cold restore has not settled.
  const reassigned = { ...localItem, owner: { botId: 'b', name: 'Docs bot' } }
  read(local, landed([]))
  read(localB, landed([reassigned]))

  mount(group)
  await waitFor(() => expect(pane()?.dataset.bot).toBe('b'))
  expect(pane()?.dataset.coldPhase).toBe('cold_pending')
  expect(store.callBotRpc).not.toHaveBeenCalled()

  // Unmount mid-load (before shown settles) and remount with the item now off-page.
  cleanup()
  read(localB, landed([]))
  mount(group)
  await waitFor(() => expect(pane()?.dataset.bot).toBe('b'))
  expect(pane()?.dataset.coldPhase).toBe('cold_pending')
  expect(store.callBotRpc).not.toHaveBeenCalled()
})

it('invalidates prior saved old/A when a pending explicit group switch cannot resolve', async () => {
  const group = makeGroup()
  seedSavedGroupItem(group, pairedItem.uid, paired)
  openBotItem(group, 'uid-unowned-chip')

  mount(group)
  expect(await screen.findByText(localItem.title)).toBeTruthy()
  expect(pane()).toBeNull()
  expect(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY)).toBeNull()
  expect(telemetryTrack).not.toHaveBeenCalled()
})

it('handles cold restore member_removed by clearing storage and leaving the list usable', async () => {
  const group = makeGroup()
  seedSavedGroupItem(group, pairedItem.uid, paired)

  // Member was removed from the group while Orca was closed.
  const withoutRemote: BotGroup = { ...group, remoteMembers: [] }
  mount(withoutRemote)

  expect(await screen.findByText(localItem.title)).toBeTruthy()
  expect(pane()).toBeNull()
  expect(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY)).toBeNull()
  expect(telemetryTrack).toHaveBeenCalledExactlyOnceWith('bot_item_restore_outcome', {
    panel: 'group',
    result: 'member_removed'
  })
  expect(store.callBotRpc).not.toHaveBeenCalled()
})

it('defers cold restore offline, recovers on live reconnect without remount, and reports once total', async () => {
  const group = makeGroup()
  seedSavedGroupItem(group, pairedItem.uid, paired)
  hosts('offline')
  read(paired, evicted)

  mount(group)
  expect(await screen.findByText(localItem.title)).toBeTruthy()
  expect(listDisabled()).toBe(false)
  expect(pane()).toBeNull()
  expect(telemetryTrack).toHaveBeenCalledExactlyOnceWith('bot_item_restore_outcome', {
    panel: 'group',
    result: 'offline'
  })
  expect(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY)).toContain(pairedItem.uid)
  expect(store.callBotRpc).not.toHaveBeenCalled()

  // Reconnect while still mounted reopens the deferred item automatically without a second event.
  read(paired, landed([pairedItem]))
  act(() => hosts('live'))
  await waitFor(() => expect(pane()?.dataset.bot).toBe('p'))
  expect(pane()?.dataset.coldPhase).toBe('cold_pending')

  act(() => store.getOnColdOutcome()?.('shown'))
  expect(pane()?.dataset.coldPhase).toBe('settled')
  expect(telemetryTrack).toHaveBeenCalledTimes(1)
})
