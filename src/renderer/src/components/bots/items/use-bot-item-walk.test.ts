// @vitest-environment happy-dom
import { useState, useSyncExternalStore } from 'react'
import type { GroupItemOwner } from '../groups/bot-group-items-scope'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  markBotsListFailed,
  publishBots,
  readBots,
  setBotHostListing,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { noteBotHostCameBack } from '@/lib/bot-host-link-read'
import { botHostKey } from '../../../../../shared/bots/hosts/bot-host-key'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import type { BotItemGroups } from '../../../../../shared/bots/bot-item-groups'
import { botItemRestoreOutcomeSchema } from '../../../../../shared/telemetry/schemas/telemetry-native-feature-event-schemas'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { useColdRestoreReconnect, useGroupOpenItemOwner } from './bot-item-cold-restore'
import { useBotItemsFilter } from './list/use-bot-items-filter'
import { useAppStore } from '@/store'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import type * as WalkModule from './use-bot-item-walk'
import {
  OPEN_BOT_ITEM_STORAGE_KEY,
  useBotItemWalk,
  type BotItemWalkList
} from './use-bot-item-walk'
import type { BotItemsClosedPage } from './list/use-bot-items-shown-list'

const closed = (number: number): BotItem => makeTestBotItem(number, { status: 'done' })

// Closed holds 2 loaded items of the host's 3: stepping past the second reads the next page.
const loaded = [closed(1), closed(2)]
const groups: BotItemGroups = {
  needs_you: [],
  working: [],
  waiting: [],
  planned: [],
  snoozed: [],
  stale: [],
  closed: loaded
}

function pagedList(): {
  list: BotItemWalkList
  land: (page: BotItemsClosedPage) => Promise<void>
} {
  let resolve: ((page: BotItemsClosedPage) => void) | null = null
  const list: BotItemWalkList = {
    groups,
    closedTotal: 3,
    closedEnded: false,
    loadMoreClosed: () =>
      new Promise<BotItemsClosedPage>((done) => {
        resolve = done
      })
  }
  const land = async (page: BotItemsClosedPage): Promise<void> => {
    await act(async () => {
      resolve?.(page)
    })
  }
  return { list, land }
}

/** Imports a fresh walk module instance (separate in-memory openByBot map, same localStorage). */
async function freshWalkModule(): Promise<typeof WalkModule> {
  vi.resetModules()
  return import('./use-bot-item-walk')
}

const telemetryTrack = vi.fn<(name: string, props: unknown) => Promise<boolean>>(async () => true)

beforeEach(() => {
  telemetryTrack.mockClear()
  vi.stubGlobal('api', { telemetryTrack })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
})

const storage = OPEN_BOT_ITEM_STORAGE_KEY
const saved = (): Record<string, unknown> => JSON.parse(localStorage.getItem(storage) ?? '{}')
function seed(key: string, uid: string, ownerKey?: string): void {
  localStorage.setItem(storage, JSON.stringify({ [key]: { uid, ownerKey } }))
}

function mount(key: string, useWalk = useBotItemWalk, skipColdRestore = false) {
  return renderHook(() => useWalk(pagedList().list, key, { skipColdRestore }))
}

it('uses a default changed in another window only on the next visit', () => {
  const settings = useAppStore.getState().settings
  try {
    useAppStore.setState({ settings: createGlobalSettingsFixture({ botItemsNeedsYouOnly: false }) })
    const useVisit = () => useBotItemsFilter('group:default')
    const first = renderHook(useVisit)
    expect(first.result.current[0].needsYou).toBe(false)
    act(() => {
      useAppStore.setState({
        settings: createGlobalSettingsFixture({ botItemsNeedsYouOnly: true })
      })
    })
    expect(first.result.current[0].needsYou).toBe(false)
    first.unmount()
    expect(renderHook(useVisit).result.current[0].needsYou).toBe(true)
  } finally {
    useAppStore.setState({ settings })
  }
})

it('keeps the Closed page loader when restoring a walk over the Needs you default', async () => {
  const key = 'restore-filter'
  const { list, land } = pagedList()
  function useVisit() {
    const [filter, pick] = useBotItemsFilter(key)
    const walk = useBotItemWalk(filter.needsYou ? { ...list, loadMoreClosed: null } : list, key)
    return { filter, pick, walk }
  }
  const first = renderHook(useVisit)
  act(() => first.result.current.pick({ chatIds: null, botIds: null, needsYou: false }))
  act(() => first.result.current.walk.open('uid-2'))
  first.unmount()
  const next = renderHook(useVisit)
  expect(next.result.current.filter.needsYou).toBe(false)
  act(() => next.result.current.walk.step(1))
  await land({ items: [closed(3)], more: false })
  expect(next.result.current.walk.uid).toBe('uid-3')
  act(() => next.result.current.walk.close())
  next.unmount()
  expect(renderHook(useVisit).result.current.filter.needsYou).toBe(true)
})

it('ignores an obsolete Closed page after unmount in memory and on disk', async () => {
  const { list, land } = pagedList()
  const key = 'obsolete-page'
  const first = renderHook(() => useBotItemWalk(list, key))
  act(() => first.result.current.open('uid-2'))
  act(() => first.result.current.step(1))
  expect(first.result.current.pending).toBe(true)
  first.unmount()
  const second = mount(key)
  act(() => second.result.current.open('new'))
  await land({ items: [closed(3)], more: false })
  expect(saved()[key]).toEqual({ uid: 'new' })
  second.unmount()
  expect(mount(key).result.current.uid).toBe('new')
})

it('reopens after restart without rewriting and remembers Back across restart', async () => {
  const key = 'restart'
  const first = mount(key)
  act(() => first.result.current.open('uid-2'))
  expect(saved()).toEqual({ [key]: { uid: 'uid-2' } })
  first.unmount()
  const restart = await freshWalkModule()
  const writes = vi.spyOn(Storage.prototype, 'setItem')
  const second = mount(key, restart.useBotItemWalk)
  expect(second.result.current).toMatchObject({
    uid: 'uid-2',
    coldPhase: 'cold_pending',
    place: null
  })
  expect(writes).not.toHaveBeenCalled()
  seed(key, 'other-window')
  act(() => second.result.current.close())
  expect(second.result.current.uid).toBeNull()
  expect(localStorage.getItem(storage)).toBeNull()
  second.unmount()
  expect(mount(key, (await freshWalkModule()).useBotItemWalk).result.current.uid).toBeNull()
  expect(telemetryTrack).not.toHaveBeenCalled()
})

function denied(): never {
  throw new Error('storage blocked')
}

it('reads storage once across five Home mounts and ignores another window’s selection', () => {
  const key = 'home'
  const getItem = localStorage.getItem
  let reads = 0
  Object.defineProperty(localStorage, 'getItem', {
    value(name: string) {
      if (name === storage) {
        reads++
      }
      return getItem.call(localStorage, name)
    }
  })
  try {
    for (let i = 0; i < 5; i++) {
      mount(key).unmount()
    }
    expect(reads).toBe(1)
    seed(key, 'other')
    expect(mount(key).result.current.uid).toBeNull()
  } finally {
    Object.defineProperty(localStorage, 'getItem', { value: getItem })
  }
})

it('clears the older selection immediately after a refused write', () => {
  const key = 'refused'
  seed(key, 'old')
  const { result } = mount(key)
  const setItem = localStorage.setItem
  Object.defineProperty(localStorage, 'setItem', { value: denied })
  try {
    act(() => result.current.open('new'))
  } finally {
    Object.defineProperty(localStorage, 'setItem', { value: setItem })
  }
  expect(result.current.uid).toBe('new')
  expect(localStorage.getItem(storage)).toBeNull()
})

it('keeps Home on remount even when storage removal fails', () => {
  seed('blocked', 'stale')
  const first = mount('blocked')
  expect(first.result.current.uid).toBe('stale')
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(denied)
  act(() => first.result.current.close())
  first.unmount()
  expect(mount('blocked').result.current.uid).toBeNull()
})

it('isolates the same bot ID across hosts after restart', async () => {
  const keys = ['local', 'runtime:env-1'].map((host) => botHostKey(host, 'shared'))
  for (const key of keys) {
    const panel = mount(key)
    act(() => panel.result.current.open(`uid-${key}`))
    panel.unmount()
  }
  const restart = await freshWalkModule()
  for (const key of keys) {
    expect(mount(key, restart.useBotItemWalk).result.current.uid).toBe(`uid-${key}`)
  }
})

it('evicts the oldest of 65 saved selections', () => {
  for (let i = 0; i < 65; i++) {
    const panel = mount(`limit-${i}`)
    act(() => panel.result.current.open(`uid-${i}`))
    panel.unmount()
  }
  expect(Object.keys(saved())).toHaveLength(64)
  expect(saved()['limit-0']).toBeUndefined()
})

it('ignores corrupt, oversized, numeric and unowned entries and tolerates blocked storage', () => {
  localStorage.setItem(storage, '{not-json')
  expect(mount('corrupt').result.current.uid).toBeNull()
  seed('big', 'x'.repeat(70_000))
  expect(mount('big').result.current.uid).toBeNull()
  seed('numeric', '12345')
  expect(mount('numeric').result.current.uid).toBeNull()
  seed('group:unowned', 'no-owner')
  expect(mount('group:unowned').result.current.uid).toBeNull()
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied)
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied)
  const safe = mount('safe')
  expect(safe.result.current.uid).toBeNull()
  act(() => safe.result.current.open('uid-mem'))
  expect(safe.result.current.uid).toBe('uid-mem')
})

const ownerA = botHostKey('local', 'a')
const ownerB = botHostKey('local', 'b')
const ownerC = botHostKey('local', 'c')

it('clears a skipped saved selection before an unresolved switch closes', async () => {
  const key = 'group:skip'
  seed(key, 'old', ownerA)
  const panel = mount(key, useBotItemWalk, true)
  expect(panel.result.current).toMatchObject({ uid: null, coldPhase: null })
  act(() => panel.result.current.open('new'))
  expect(localStorage.getItem(storage)).toBeNull()
  act(() => panel.result.current.close())
  expect(localStorage.getItem(storage)).toBeNull()
  panel.unmount()
  expect(mount(key, (await freshWalkModule()).useBotItemWalk).result.current.uid).toBeNull()
  expect(telemetryTrack).not.toHaveBeenCalled()
})

it('preserves another window’s selection on late missing cleanup and automatic close', async () => {
  seed('late', 'old')
  const a = mount('late').result
  const b = mount('late', (await freshWalkModule()).useBotItemWalk).result
  expect(a.current.uid).toBe('old')
  act(() => b.current.open('new'))
  act(() => a.current.settleColdRestore('missing'))
  expect(a.current.uid).toBeNull()
  expect(saved().late).toEqual({ uid: 'new' })

  const key = 'group:auto-close'
  const panel = mount(key)
  act(() => panel.result.current.open('old', ownerA))
  seed(key, 'new', ownerB)
  act(() => panel.result.current.close({ automatic: true }))
  expect(panel.result.current.uid).toBeNull()
  expect(saved()[key]).toEqual({ uid: 'new', ownerKey: ownerB })
})

const members = ['a', 'b'].map((id) => ({ ...fixtureCos, id }))
const groupOf = (list: readonly (typeof members)[number][]) => ({
  ...fixtureCos,
  revision: 1,
  replyMode: { kind: 'mentions' as const },
  members: list.map(({ id }) => ({ botId: id, sessionId: id }))
})
const group = groupOf(members)
function mountGroup(
  key: string,
  groupMembers: readonly (typeof members)[number][] = members,
  rowBot: (typeof members)[number] | null = members[1],
  initialState: 'pending' | 'loading' | 'ready' | 'failed' | 'offline' = 'pending'
) {
  const targetGroup = groupMembers === members ? group : groupOf(groupMembers)
  return renderHook(
    (state: typeof initialState) => {
      const walk = useBotItemWalk(pagedList().list, key)
      const [owner, setOwner] = useState<GroupItemOwner | null>(null)
      const { openBot } = useGroupOpenItemOwner(
        targetGroup,
        walk,
        groupMembers,
        walk.uid && state === 'ready' ? rowBot : null,
        owner,
        setOwner,
        state === 'pending'
          ? []
          : groupMembers.map((bot) => ({
              bot,
              state: state === 'offline' ? ('ready' as const) : state,
              offline: state === 'offline'
            }))
      )
      return { ...walk, openBot }
    },
    { initialProps: initialState }
  )
}

const catalogAnswer = { threadReplies: false, webhooks: undefined }

it('keeps a departed owner’s item until the group member catalog arrives', () => {
  const key = 'group:before-catalog'
  seed(key, 'old', ownerA)
  const onlyB = groupOf([members[1]])
  const panel = renderHook(() => {
    const bots = useSyncExternalStore(subscribeToBotChanges, readBots)
    const walk = useBotItemWalk(pagedList().list, key)
    const [owner, setOwner] = useState<GroupItemOwner | null>(null)
    useGroupOpenItemOwner(onlyB, walk, bots, bots[0] ?? null, owner, setOwner, [])
    return walk
  })
  expect(saved()[key]).toEqual({ uid: 'old', ownerKey: ownerA })
  act(() => publishBots([members[1]], catalogAnswer))
  expect(panel.result.current.ownerKey).toBe(ownerB)
  expect(saved()[key]).toEqual({ uid: 'old', ownerKey: ownerB })
})

it.each(['catalog', 'items'] as const)('keeps a departed owner’s item on %s errors', (source) => {
  for (const state of ['failed', 'offline'] as const) {
    const key = `group:${source}-${state}`
    seed(key, 'old', ownerA)
    setBotHostListing({ hosts: [], updateNeeded: [] })
    const offline = source === 'catalog' && state === 'offline'
    setBotHostListing({
      hosts: [{ hostId: 'local', state: offline ? 'offline' : 'live' }],
      updateNeeded: []
    })
    if (source === 'items') {
      publishBots([members[1]], catalogAnswer)
    } else if (!offline) {
      markBotsListFailed('local')
    }
    const panel = mountGroup(key, [members[1]], null, source === 'items' ? state : 'ready')
    expect(saved()[key]).toEqual({ uid: 'old', ownerKey: ownerA })
    expect(panel.result.current.coldDeferredReason).toBe(state === 'failed' ? 'read_failed' : state)
    if (source === 'items' && state === 'offline') {
      panel.rerender('ready')
      expect(saved()[key]).toBeUndefined()
    }
    panel.unmount()
  }
})

it('retries a departed owner’s item once the failed member read clears', () => {
  const key = 'group:read-recovery'
  seed(key, 'old', ownerA)
  publishBots([members[1]], catalogAnswer)
  const panel = mountGroup(key, [members[1]], members[1], 'failed')
  panel.rerender('failed')
  expect(panel.result.current.coldDeferredReason).toBe('read_failed')
  panel.rerender('loading')
  expect(panel.result.current.coldPhase).toBe('cold_pending')
  panel.rerender('ready')
  expect(panel.result.current.openBot).toBe(members[1])
  expect(saved()[key]).toEqual({ uid: 'old', ownerKey: ownerB })
  panel.unmount()
})

it('restores under a current member when the saved owner left, while preferring active owners and rejecting removed ones', () => {
  const onlyB = [members[1]]
  publishBots(onlyB, catalogAnswer)
  const removed = { ...fixtureCos, id: 'c' }

  seed('group:keep-a', 'old', ownerA)
  const keepA = mountGroup('group:keep-a', members, members[1], 'ready')
  expect(keepA.result.current).toMatchObject({
    openBot: members[0],
    ownerKey: ownerA,
    coldPhase: 'cold_pending'
  })
  keepA.unmount()

  seed('group:reassigned', 'old', ownerA)
  const reassigned = mountGroup('group:reassigned', onlyB)
  expect(reassigned.result.current).toMatchObject({ openBot: null, coldPhase: 'cold_pending' })
  expect(saved()['group:reassigned']).toEqual({ uid: 'old', ownerKey: ownerA })
  reassigned.rerender('loading')
  expect(reassigned.result.current.coldPhase).toBe('cold_pending')
  reassigned.rerender('ready')
  expect(reassigned.result.current).toMatchObject({
    openBot: members[1],
    ownerKey: ownerB,
    coldPhase: 'cold_pending'
  })
  expect(saved()['group:reassigned']).toEqual({ uid: 'old', ownerKey: ownerB })
  expect(telemetryTrack).not.toHaveBeenCalled()
  reassigned.unmount()

  for (const [key, bot] of [
    ['group:no-match', null],
    ['group:removed-c', removed],
    ['group:removed-a', members[0]]
  ] as const) {
    telemetryTrack.mockClear()
    seed(key, 'old', ownerA)
    const gone = mountGroup(key, onlyB, bot)
    expect(gone.result.current.coldPhase).toBe('cold_pending')
    gone.rerender('ready')
    expect(gone.result.current).toMatchObject({ uid: null, openBot: null, coldPhase: null })
    expect(saved()[key]).toBeUndefined()
    expect(telemetryTrack).toHaveBeenCalledExactlyOnceWith('bot_item_restore_outcome', {
      panel: 'group',
      result: 'member_removed'
    })
    gone.unmount()
  }
  seed('group:empty', 'old', ownerA)
  expect(mountGroup('group:empty', []).result.current.uid).toBeNull()
  expect(saved()['group:empty']).toBeUndefined()
})

it.each(['pending', 'settled'])(
  'protects newer writes through %s owner repair and markGone',
  async (phase) => {
    const key = `group:${phase}`
    seed(key, 'old', ownerA)
    const a = mountGroup(key)
    const b = mount(key, (await freshWalkModule()).useBotItemWalk).result
    if (phase === 'settled') {
      act(() => a.result.current.settleColdRestore('shown'))
    }
    act(() => b.current.open('new', ownerC))
    a.rerender('ready')
    if (phase === 'pending') {
      expect(a.result.current.openBot).toBe(members[0])
      expect(a.result.current.ownerKey).toBe(ownerA)
      act(() => a.result.current.settleColdRestore('shown'))
    }
    expect(a.result.current.ownerKey).toBe(ownerB)
    expect(saved()[key]).toEqual({ uid: 'new', ownerKey: ownerC })
    act(() => a.result.current.markGone('old'))
    expect(saved()[key]).toEqual({ uid: 'new', ownerKey: ownerC })
  }
)

it('keeps a reassigned off-page owner through pending and warm remounts', () => {
  const key = 'group:remount'
  seed(key, 'old', ownerA)
  const first = mount(key)
  expect(first.result.current).toMatchObject({ coldPhase: 'cold_pending', ownerKey: ownerA })
  act(() => first.result.current.setOwnerKey('old', ownerB))
  expect(saved()[key]).toEqual({ uid: 'old', ownerKey: ownerB })
  first.unmount()
  const pending = mountGroup(key)
  expect(pending.result.current).toMatchObject({
    uid: 'old',
    coldPhase: 'cold_pending',
    ownerKey: ownerB
  })
  expect(pending.result.current.openBot).toBe(members[1])
  act(() => pending.result.current.settleColdRestore('shown'))
  expect(pending.result.current).toMatchObject({ coldPhase: 'settled', ownerKey: ownerB })
  expect(telemetryTrack).toHaveBeenCalledExactlyOnceWith('bot_item_restore_outcome', {
    panel: 'group',
    result: 'shown'
  })
  expect(botItemRestoreOutcomeSchema.safeParse(telemetryTrack.mock.calls[0]?.[1]).success).toBe(
    true
  )
  pending.unmount()
  const warm = mountGroup(key).result
  expect(warm.current).toMatchObject({ uid: 'old', coldPhase: null, ownerKey: ownerB })
  expect(warm.current.openBot).toBe(members[1])
  act(() => warm.current.settleColdRestore('shown'))
  expect(telemetryTrack).toHaveBeenCalledTimes(1)
  act(() => warm.current.markGone('old'))
  expect(saved()[key]).toBeUndefined()
})

const hostId = 'runtime:env-reconnect'
function host(state: 'offline' | 'live'): void {
  setBotHostListing({
    hosts: [
      { hostId: 'local', state: 'live' },
      { hostId, state }
    ],
    updateNeeded: []
  })
}
function deferred(key: string, reason: 'offline' | 'read_failed', live = false) {
  seed(key, 'old')
  host(live ? 'live' : 'offline')
  const panel = renderHook(() => {
    const walk = useBotItemWalk(pagedList().list, key)
    useColdRestoreReconnect(hostId, walk)
    return walk
  })
  expect(panel.result.current.coldPhase).toBe('cold_pending')
  act(() => panel.result.current.settleColdRestore(reason))
  expect(panel.result.current).toMatchObject({ uid: null, coldPhase: 'cold_deferred' })
  expect(saved()[key]).toEqual({ uid: 'old' })
  expect(telemetryTrack).toHaveBeenCalledExactlyOnceWith('bot_item_restore_outcome', {
    panel: 'bot',
    result: reason
  })
  return panel
}

it.each(['offline', 'read_failed'] as const)(
  'retries %s on reconnect and reports once',
  (reason) => {
    const { result } = deferred(reason, reason)
    act(() => host('live'))
    expect(result.current).toMatchObject({ uid: 'old', coldPhase: 'cold_pending' })
    act(() => result.current.settleColdRestore('shown'))
    expect(result.current.coldPhase).toBe('settled')
    expect(telemetryTrack).toHaveBeenCalledTimes(1)
  }
)

it('retries a failed read when only the matching live host stream recovers', () => {
  const { result } = deferred('stream', 'read_failed', true)
  act(() => noteBotHostCameBack('local'))
  expect(result.current.coldPhase).toBe('cold_deferred')
  act(() => noteBotHostCameBack(hostId))
  expect(result.current).toMatchObject({ uid: 'old', coldPhase: 'cold_pending' })
})

it('cancels a deferred restore on deliberate navigation', () => {
  const { result } = deferred('nav', 'offline')
  act(() => result.current.open('new'))
  act(() => host('live'))
  expect(result.current).toMatchObject({ uid: 'new', coldPhase: null })
})

it('retries a transient failure on remount without reporting twice', () => {
  deferred('flaky', 'read_failed').unmount()
  const { result } = mount('flaky')
  expect(result.current).toMatchObject({ uid: 'old', coldPhase: 'cold_pending' })
  act(() => result.current.settleColdRestore('shown'))
  expect(result.current.coldPhase).toBe('settled')
  expect(telemetryTrack).toHaveBeenCalledTimes(1)
})
