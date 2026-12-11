// @vitest-environment happy-dom

// A group's open item reopened as the panel remounts, through the real member readers, merge and walk
// memory. Only each member's item read is faked: a kept list is the read cache's hit, a missing one its
// eviction, and the host listing says which computers are online.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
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

type Read = {
  read: BotItemsListRead | null
  state: 'loading' | 'ready' | 'failed'
  landed: boolean
}

const store = vi.hoisted(() => {
  const reads = new Map<string, Read>()
  const listeners = new Set<() => void>()
  const bots: unknown[] = []
  let version = 0
  return {
    reads,
    bots,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    version: () => version,
    changed: () => {
      version++
      listeners.forEach((listener) => listener())
    }
  }
})

const NOW = { needs: [], stoppedForSignIn: [], working: 0, needsYou: 0 }
const ACTIVITY = { runs: [] }
const FACES = { retain: () => () => {}, retryFailed: () => {} }
const retry = (): void => {}

vi.mock('@/lib/bot-catalog', () => ({ useBots: () => store.bots }))
// An item no read holds is asked of each member's computer before it closes; none of them names an owner.
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHostsModule>()),
  callBotRpc: async () => null
}))
vi.mock('./items/use-bot-items', async () => {
  const { useSyncExternalStore } = await import('react')
  const { botRefKey: keyOf } = await import('@/lib/bot-hosts')
  const NO_CHAT = { read: null, failed: false, retry: () => {}, readMore: async () => null }
  return {
    KEPT_ITEM_LISTS: 20,
    readMoreBotItems: async () => null,
    useBotChatItems: () => NO_CHAT,
    useBotItems: (bot: Bot) => {
      useSyncExternalStore(store.subscribe, store.version)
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
// Each listed row opens its item; the pane says whose it is, and its own read can find it gone.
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
vi.mock('./items/BotItemPane', () => ({
  BotItemPane: ({
    bot,
    uid,
    offline,
    walk,
    onBack
  }: {
    bot: Bot
    uid: string
    offline: boolean
    walk: { markGone: (uid: string) => void; step: (direction: 1 | -1) => void }
    onBack: () => void
  }) => (
    <div data-testid="pane" data-bot={bot.id} data-uid={uid} data-offline={String(offline)}>
      <button type="button" onClick={onBack}>
        Back
      </button>
      <button
        type="button"
        disabled={offline}
        onClick={() => {
          if (!offline) {
            walk.step(1)
          }
        }}
      >
        Next
      </button>
      <button
        type="button"
        disabled={offline}
        onClick={() => {
          if (!offline) {
            walk.step(-1)
          }
        }}
      >
        Previous
      </button>
      <button type="button" onClick={() => walk.markGone(uid)}>
        Item read: gone
      </button>
    </div>
  )
}))

// Only what the panel and its readers read of a bot.
type TestBot = BotRef & { name: string; avatar: null; paused: boolean }
const local: TestBot = { id: 'a', name: 'Release bot', hostId: 'local', avatar: null, paused: true }
const paired = (environmentId: string): TestBot => ({
  ...local,
  id: 'p',
  name: 'Paired bot',
  hostId: `runtime:${environmentId}`
})
const remote = (environmentId: string) => ({
  environmentId,
  botId: 'p',
  chatSessionId: 'chat-p',
  computer: 'Studio',
  joinedAfter: 0,
  name: 'Paired bot',
  avatar: null,
  agent: 'claude' as const
})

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
const deepClosed = makeTestBotItem(3, {
  status: 'done',
  owner: { botId: 'a', name: 'Release bot' },
  chat: { kind: 'chat', id: 'room-a', title: 'Release crew' }
})

const listOf = (items: BotItem[], more = false): BotItemsListRead => ({
  items,
  counts: {},
  seenEventId: 'e1',
  ...(more ? { nextClosedCursor: 'more' } : {})
})

function hosts(env1: 'live' | 'offline'): void {
  setBotHostListing({
    hosts: [
      { hostId: 'local', state: 'live' },
      { hostId: 'runtime:env-1', state: env1 },
      { hostId: 'runtime:env-2', state: 'live' }
    ],
    updateNeeded: []
  })
}

function read(bot: TestBot, value: Read): void {
  store.reads.set(botRefKey(bot), value)
}
const landed = (items: BotItem[], more = false): Read => ({
  read: listOf(items, more),
  state: 'ready',
  landed: true
})
// Kept from before the remount; its refresh can't reach an offline computer.
const kept = (items: BotItem[]): Read => ({ read: listOf(items), state: 'loading', landed: false })
// The read cache let it go: nothing to show until the computer answers.
const evicted: Read = { read: null, state: 'failed', landed: false }

// A fresh group per test: the walk keeps its open item by group for the app session.
let groups = 0
function makeGroup(environmentId = 'env-1'): BotGroup {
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
    remoteMembers: [remote(environmentId)]
  }
}

function mount(group: BotGroup): void {
  render(<BotGroupItemsPanel group={group} />)
}

/** Opens a row, then unmounts as a workspace switch does; the walk keeps the item. */
function openThenLeave(group: BotGroup, title: string): void {
  mount(group)
  fireEvent.click(screen.getByText(title))
  expect(screen.getByTestId('pane')).toBeTruthy()
  cleanup()
}

const pane = (): HTMLElement | null => screen.queryByTestId('pane')
const listDisabled = (): boolean | undefined =>
  document.querySelector<HTMLFieldSetElement>('fieldset')?.disabled

beforeEach(() => {
  store.reads.clear()
  store.bots = [paired('env-1'), local]
  hosts('live')
  read(local, landed([localItem]))
  read(paired('env-1'), landed([pairedItem]))
})

afterEach(cleanup)

it('reopens a paired member’s item from its kept list while its computer is offline', () => {
  const group = makeGroup()
  openThenLeave(group, pairedItem.title)
  hosts('offline')
  read(paired('env-1'), kept([pairedItem]))
  mount(group)
  expect(pane()?.dataset.bot).toBe('p')
  expect(pane()?.dataset.offline).toBe('true')
})

it('reopens it with its list evicted, Back leads to a usable list, and its owner is let go', () => {
  const group = makeGroup()
  openThenLeave(group, pairedItem.title)
  hosts('offline')
  read(paired('env-1'), evicted)
  mount(group)
  // No read holds it, but its member did: the item reads itself, and Back is the way out.
  expect(pane()?.dataset.bot).toBe('p')
  fireEvent.click(screen.getByText('Back'))
  expect(pane()).toBeNull()
  // The offline member isn't held any more, so the local member's list is live.
  expect(listDisabled()).toBe(false)
  fireEvent.click(screen.getByText(localItem.title))
  expect(pane()?.dataset.bot).toBe('a')
  expect(pane()?.dataset.offline).toBe('false')
})

it('keeps the reopened item through the computer coming back, then reads it from its list', () => {
  const group = makeGroup()
  openThenLeave(group, pairedItem.title)
  hosts('offline')
  read(paired('env-1'), evicted)
  mount(group)
  expect(pane()?.dataset.offline).toBe('true')
  act(() => {
    hosts('live')
    read(paired('env-1'), landed([pairedItem]))
    store.changed()
  })
  expect(pane()?.dataset.bot).toBe('p')
  expect(pane()?.dataset.offline).toBe('false')
  fireEvent.click(screen.getByText('Back'))
  expect(listDisabled()).toBe(false)
})

it('keeps a reopened deep Closed row its member’s first page leaves out, until its own read finds it gone', () => {
  read(local, landed([localItem, deepClosed]))
  const group = makeGroup()
  openThenLeave(group, deepClosed.title)
  // The first read after the remount holds only the first page: the row is deeper.
  read(local, landed([localItem], true))
  mount(group)
  expect(pane()?.dataset.bot).toBe('a')
  // The item's own read is what says it's gone.
  fireEvent.click(screen.getByText('Item read: gone'))
  expect(pane()).toBeNull()
  cleanup()
  mount(group)
  expect(pane()).toBeNull()
})

// Two deep Closed rows of different members, in that order.
const newer = makeTestBotItem(4, {
  status: 'done',
  lastActivityAt: 20,
  owner: { botId: 'a', name: 'Release bot' },
  chat: { kind: 'chat', id: 'room-a', title: 'Release crew' }
})
const older = makeTestBotItem(5, {
  status: 'done',
  lastActivityAt: 10,
  owner: { botId: 'p', name: 'Paired bot' },
  chat: { kind: 'chat', id: 'room-a', title: 'Release crew' }
})

/** Reopens `newer` after a remount whose first pages leave out both rows. */
function reopenDeepRows(): void {
  read(local, landed([localItem, newer]))
  read(paired('env-1'), landed([pairedItem, older]))
  const group = makeGroup()
  openThenLeave(group, newer.title)
  read(local, landed([localItem], true))
  read(paired('env-1'), landed([pairedItem], true))
  mount(group)
  expect(pane()?.dataset.uid).toBe(newer.uid)
}

function reads(change: () => void): void {
  act(() => {
    change()
    store.changed()
  })
}

it('steps from a reopened deep Closed row to a neighbour no read holds yet, and back', () => {
  reopenDeepRows()
  // The walk's kept sequence steps onto the other member's row: it stays up, from that member.
  fireEvent.click(screen.getByText('Next'))
  expect(pane()?.dataset.uid).toBe(older.uid)
  expect(pane()?.dataset.bot).toBe('p')
  fireEvent.click(screen.getByText('Previous'))
  expect(pane()?.dataset.uid).toBe(newer.uid)
  expect(pane()?.dataset.bot).toBe('a')
})

it('closes a neighbour a read held while it wasn’t open once the read drops it', () => {
  reopenDeepRows()
  fireEvent.click(screen.getByText('Next'))
  expect(pane()?.dataset.uid).toBe(older.uid)
  fireEvent.click(screen.getByText('Previous'))
  // Its member's read reaches it while another item is open, then the item is removed.
  reads(() => read(paired('env-1'), landed([pairedItem, older])))
  reads(() => read(paired('env-1'), landed([pairedItem])))
  fireEvent.click(screen.getByText('Next'))
  // No read holds it now and its remembered owner was spent: back to the list, as any removed item.
  expect(pane()).toBeNull()
})

it('keeps a neighbour a read held while it wasn’t open once that member’s computer goes offline', () => {
  reopenDeepRows()
  // Its member's read reaches it while another item is open, then the computer goes offline and the
  // read cache lets the list go: the member isn't read, but the item is still there.
  reads(() => read(paired('env-1'), landed([pairedItem, older])))
  reads(() => {
    hosts('offline')
    read(paired('env-1'), evicted)
  })
  fireEvent.click(screen.getByText('Next'))
  expect(pane()?.dataset.uid).toBe(older.uid)
  expect(pane()?.dataset.bot).toBe('p')
  expect(pane()?.dataset.offline).toBe('true')
})

it('keeps a neighbour seen removed closed after its member’s computer goes offline', () => {
  reopenDeepRows()
  // Its member's read reaches it and then leaves it out: removed. Then that computer goes offline and its
  // list is let go, so nothing reads the member any more.
  reads(() => read(paired('env-1'), landed([pairedItem, older])))
  reads(() => read(paired('env-1'), landed([pairedItem])))
  reads(() => {
    hosts('offline')
    read(paired('env-1'), evicted)
  })
  fireEvent.click(screen.getByText('Next'))
  expect(pane()).toBeNull()
})

// A landed read of the paired member whose Closed rows stop at `cursor` (a Closed page below failed, or
// isn't read again yet): it says nothing of a row below that place.
const stopsAt = (items: BotItem[], cursor: string): Read => ({
  read: { ...listOf(items), nextClosedCursor: cursor },
  state: 'ready',
  landed: true
})

it('keeps a neighbour a read held when a later read stops above it, then its computer goes offline', () => {
  reopenDeepRows()
  // Its member's read reaches it, then a refresh's Closed page fails: the read stands with the first
  // page only, ending above the row (activity 15, the row's is 10). That isn't proof it was removed.
  reads(() => read(paired('env-1'), landed([pairedItem, older])))
  reads(() => read(paired('env-1'), stopsAt([pairedItem], '15:1')))
  reads(() => {
    hosts('offline')
    read(paired('env-1'), evicted)
  })
  fireEvent.click(screen.getByText('Next'))
  expect(pane()?.dataset.uid).toBe(older.uid)
  expect(pane()?.dataset.bot).toBe('p')
})

it('closes a neighbour a later read leaves out while reading past its place', () => {
  reopenDeepRows()
  // This read's Closed rows go on below the row's place (activity 5) without it: removed.
  reads(() => read(paired('env-1'), landed([pairedItem, older])))
  reads(() => read(paired('env-1'), stopsAt([pairedItem], '5:1')))
  reads(() => {
    hosts('offline')
    read(paired('env-1'), evicted)
  })
  fireEvent.click(screen.getByText('Next'))
  expect(pane()).toBeNull()
})

it('closes a neighbour whose activity moved it up before it was removed', () => {
  reopenDeepRows()
  // Its member's read holds it at activity 10, then again after a comment moves it to 30; then it's
  // removed, and a refresh ending at 20 (above where it first sat, below where it now sits) leaves it out.
  reads(() => read(paired('env-1'), landed([pairedItem, older])))
  reads(() => read(paired('env-1'), landed([pairedItem, { ...older, lastActivityAt: 30 }])))
  reads(() => read(paired('env-1'), stopsAt([pairedItem], '20:1')))
  reads(() => {
    hosts('offline')
    read(paired('env-1'), evicted)
  })
  fireEvent.click(screen.getByText('Next'))
  expect(pane()).toBeNull()
})

it('releases a held paired owner when Next steps onto a removed neighbour before its host drops', async () => {
  read(local, landed([localItem, deepClosed]))
  read(paired('env-1'), landed([pairedItem, older]))
  const group = makeGroup()
  openThenLeave(group, older.title)
  read(paired('env-1'), evicted)
  mount(group)
  expect(pane()?.dataset.uid).toBe(older.uid)
  expect(pane()?.dataset.bot).toBe('p')
  expect(pane()?.dataset.offline).toBe('false')
  reads(() => read(local, landed([localItem])))
  fireEvent.click(screen.getByText('Next'))
  expect(pane()).toBeNull()
  reads(() => hosts('offline'))
  expect(listDisabled()).toBe(false)
  await act(async () => {})
  fireEvent.click(screen.getByText(localItem.title))
  expect(pane()?.dataset.bot).toBe('a')
  expect(pane()?.dataset.offline).toBe('false')
})

it('closes a reopened item whose member moved computers once every read lands, for good', async () => {
  const group = makeGroup()
  openThenLeave(group, pairedItem.title)
  // The paired computer was replaced: the member is now another host's, which doesn't hold the item.
  const moved = { ...group, remoteMembers: [remote('env-2')] }
  store.bots = [paired('env-2'), local]
  read(paired('env-2'), landed([]))
  mount(moved)
  expect(pane()).toBeNull()
  expect(listDisabled()).toBe(false)
  // No member's computer names an owner either, so the walk closes.
  await act(async () => {})
  cleanup()
  // Nothing is held or reopened on the next remount either.
  store.bots = [paired('env-1'), local]
  mount(group)
  expect(pane()).toBeNull()
})
