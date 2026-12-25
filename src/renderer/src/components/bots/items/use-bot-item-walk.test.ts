// @vitest-environment happy-dom
import { useState } from 'react'
import type { GroupItemOwner } from '../bot-group-items-scope'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { botHostKey } from '../../../../../shared/bots/bot-host-key'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { BotItemGroups } from '../../../../../shared/bots/bot-item-groups'
import { botItemRestoreOutcomeSchema } from '../../../../../shared/telemetry/schemas/telemetry-native-feature-event-schemas'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { useColdRestoreReconnect, useGroupOpenItemOwner } from './bot-item-cold-restore'
import type * as WalkModule from './use-bot-item-walk'
import {
  OPEN_BOT_ITEM_STORAGE_KEY,
  useBotItemWalk,
  type BotItemWalkList
} from './use-bot-item-walk'
import type { BotItemsClosedPage } from './use-bot-items-shown-list'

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

let bots = 0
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

describe('useBotItemWalk: a deletion racing a Closed page read', () => {
  it('drops the deleted item from the walk when the page lands with the next item', async () => {
    const { list, land } = pagedList()
    const { result } = renderHook(() => useBotItemWalk(list, `bot-${bots++}`))
    act(() => result.current.open('uid-2'))
    expect(result.current.place).toEqual({ index: 2, total: 3 })

    act(() => result.current.step(1))
    expect(result.current.pending).toBe(true)
    // The open item is deleted while its next page reads.
    act(() => result.current.markGone('uid-2'))
    await land({ items: [closed(3)], more: false })

    // On the next item, with the deleted one out of the walk.
    expect(result.current.uid).toBe('uid-3')
    expect(result.current.pending).toBe(false)
    expect(result.current.place).toEqual({ index: 2, total: 2 })
  })

  it('keeps the item gone when the page lands without a next item', async () => {
    const { list, land } = pagedList()
    const { result } = renderHook(() => useBotItemWalk(list, `bot-${bots++}`))
    act(() => result.current.open('uid-2'))

    act(() => result.current.step(1))
    act(() => result.current.markGone('uid-2'))
    // The host had no more after all: the walk ends at the deleted item.
    await land({ items: [], more: false })
    expect(result.current.uid).toBe('uid-2')
    expect(result.current.place).toEqual({ index: 2, total: 2 })

    // Still gone: stepping away drops it from the walk.
    act(() => result.current.step(-1))
    expect(result.current.uid).toBe('uid-1')
    expect(result.current.place).toEqual({ index: 1, total: 1 })
  })

  it('does not reopen an item the deletion closed', async () => {
    const botKey = `bot-${bots++}`
    const first = renderHook(() => useBotItemWalk(pagedList().list, botKey))
    act(() => first.result.current.open('uid-2'))
    // The panel remounts (a workspace switch): the item reopens from memory.
    first.unmount()
    const { list, land } = pagedList()
    const { result } = renderHook(() => useBotItemWalk(list, botKey))
    expect(result.current.uid).toBe('uid-2')

    act(() => result.current.step(1))
    // Deleted while reopened from memory: it falls back to the list.
    act(() => result.current.markGone('uid-2'))
    expect(result.current.uid).toBeNull()
    await land({ items: [closed(3)], more: false })

    expect(result.current.uid).toBeNull()
    expect(result.current.pending).toBe(false)
  })

  it('still steps over the next page with no deletion', async () => {
    const { list, land } = pagedList()
    const { result } = renderHook(() => useBotItemWalk(list, `bot-${bots++}`))
    act(() => result.current.open('uid-2'))
    act(() => result.current.step(1))
    await land({ items: [closed(3)], more: false })
    expect(result.current.uid).toBe('uid-3')
    expect(result.current.place).toEqual({ index: 3, total: 3 })
  })
})

it('reads the next page from the held list an item opened from, not the list that replaced it', async () => {
  const opened = pagedList()
  const replacement: BotItemWalkList = {
    ...pagedList().list,
    loadMoreClosed: async () => ({ items: [closed(9)], more: false })
  }
  const botKey = `bot-${bots++}`
  const held: BotItemWalkList = { ...opened.list, held: true }
  const { result, rerender } = renderHook(({ list }) => useBotItemWalk(list, botKey), {
    initialProps: { list: held }
  })
  act(() => result.current.open('uid-2'))
  rerender({ list: replacement })
  await act(async () => result.current.step(1))
  await opened.land({ items: [closed(3)], more: false })
  expect(result.current.uid).toBe('uid-3')
})

const storage = OPEN_BOT_ITEM_STORAGE_KEY
const saved = (): Record<string, unknown> => JSON.parse(localStorage.getItem(storage) ?? '{}')
function seed(key: string, uid: string, ownerKey?: string): void {
  localStorage.setItem(storage, JSON.stringify({ [key]: { uid, ownerKey } }))
}

function mount(key: string, useWalk = useBotItemWalk, skipColdRestore = false) {
  return renderHook(() => useWalk(pagedList().list, key, { skipColdRestore }))
}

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

it('clears the older selection on Back after a refused write', () => {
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
  expect(saved()[key]).toEqual({ uid: 'old' })
  act(() => result.current.close())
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

it('preserves another window’s selection on late missing cleanup', async () => {
  seed('late', 'old')
  const a = mount('late').result
  const b = mount('late', (await freshWalkModule()).useBotItemWalk).result
  expect(a.current.uid).toBe('old')
  act(() => b.current.open('new'))
  act(() => a.current.settleColdRestore('missing'))
  expect(a.current.uid).toBeNull()
  expect(saved().late).toEqual({ uid: 'new' })
})

const members = ['a', 'b'].map((id) => ({ ...fixtureCos, id }))
const group = {
  ...fixtureCos,
  revision: 1,
  replyMode: { kind: 'mentions' as const },
  members: members.map(({ id }) => ({ botId: id, sessionId: id }))
}
function mountGroup(key: string) {
  return renderHook(
    (listed: boolean) => {
      const walk = useBotItemWalk(pagedList().list, key)
      const [owner, setOwner] = useState<GroupItemOwner | null>(null)
      const { openBot } = useGroupOpenItemOwner(
        group,
        walk,
        members,
        listed ? members[1] : null,
        owner,
        setOwner
      )
      return { ...walk, openBot }
    },
    { initialProps: false }
  )
}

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
    a.rerender(true)
    expect(a.result.current.ownerKey).toBe(ownerB)
    expect(saved()[key]).toEqual({ uid: 'new', ownerKey: ownerC })
    act(() => a.result.current.markGone('old'))
    expect(saved()[key]).toEqual({ uid: 'new', ownerKey: ownerC })
  }
)

it('keeps a reassigned off-page owner through pending and warm remounts', () => {
  const key = 'group:remount'
  seed(key, 'old', ownerA)
  const first = mountGroup(key)
  expect(first.result.current).toMatchObject({ coldPhase: 'cold_pending', ownerKey: ownerA })
  first.rerender(true)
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
function deferred(key: string, reason: 'offline' | 'read_failed') {
  seed(key, 'old')
  host('offline')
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
