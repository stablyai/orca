// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { botHostKey } from '../../../../../shared/bots/bot-host-key'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { BotItemGroups } from '../../../../../shared/bots/bot-item-groups'
import { botItemRestoreOutcomeSchema } from '../../../../../shared/telemetry/schemas/telemetry-native-feature-event-schemas'
import { useColdRestoreReconnect } from './bot-item-cold-restore'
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

describe('useBotItemWalk: restart persistence and cold restore', () => {
  it('persists on open, reopens after restart without writing, and removes empty storage on close', async () => {
    const botKey = botHostKey('local', `account-${bots++}`)
    const first = renderHook(() => useBotItemWalk(pagedList().list, botKey))
    act(() => first.result.current.open('uid-2'))
    expect(JSON.parse(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY) ?? '{}')).toEqual({
      [botKey]: { uid: 'uid-2' }
    })
    first.unmount()

    // Simulate restart with a fresh module memory.
    const launch2 = await freshWalkModule()
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const restarted = renderHook(() => launch2.useBotItemWalk(pagedList().list, botKey))
    expect(restarted.result.current.uid).toBe('uid-2')
    expect(restarted.result.current.coldPhase).toBe('cold_pending')
    expect(restarted.result.current.place).toBeNull()
    expect(setItem).not.toHaveBeenCalled()

    act(() => restarted.result.current.close())
    expect(restarted.result.current.uid).toBeNull()
    expect(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY)).toBeNull()
    restarted.unmount()

    // Restart after closing stays on Home.
    const launch3 = await freshWalkModule()
    const afterClose = renderHook(() => launch3.useBotItemWalk(pagedList().list, botKey))
    expect(afterClose.result.current.uid).toBeNull()
    expect(telemetryTrack).not.toHaveBeenCalled()
  })

  it('keeps a session clear sentinel so a failed storage remove cannot resurrect on remount', () => {
    const botKey = botHostKey('local', `refused-remove-${bots++}`)
    localStorage.setItem(
      OPEN_BOT_ITEM_STORAGE_KEY,
      JSON.stringify({ [botKey]: { uid: 'uid-stale' } })
    )
    const first = renderHook(() => useBotItemWalk(pagedList().list, botKey))
    expect(first.result.current.uid).toBe('uid-stale')

    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('storage blocked')
    })
    act(() => first.result.current.close())
    first.unmount()

    const remounted = renderHook(() => useBotItemWalk(pagedList().list, botKey))
    expect(remounted.result.current.uid).toBeNull()
  })

  it('isolates hosts, caps LRU at 64, and bounds oversized/corrupt/throwing storage', async () => {
    const id = `shared-id-${bots++}`
    const localKey = botHostKey('local', id)
    const remoteKey = botHostKey('runtime:env-1', id)
    const a = renderHook(() => useBotItemWalk(pagedList().list, localKey))
    const b = renderHook(() => useBotItemWalk(pagedList().list, remoteKey))
    act(() => a.result.current.open('uid-local'))
    act(() => b.result.current.open('uid-remote'))
    a.unmount()
    b.unmount()

    const afterRestart = await freshWalkModule()
    expect(
      renderHook(() => afterRestart.useBotItemWalk(pagedList().list, localKey)).result.current.uid
    ).toBe('uid-local')
    expect(
      renderHook(() => afterRestart.useBotItemWalk(pagedList().list, remoteKey)).result.current.uid
    ).toBe('uid-remote')

    // LRU cap: 65 distinct bots evicts the oldest entry.
    localStorage.clear()
    for (let i = 0; i < 65; i++) {
      const hook = renderHook(() =>
        useBotItemWalk(pagedList().list, botHostKey('local', `lru-${bots++}-${i}`))
      )
      act(() => hook.result.current.open(`uid-${i}`))
      hook.unmount()
    }
    const stored: Record<string, unknown> = JSON.parse(
      localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY) ?? '{}'
    )
    expect(Object.keys(stored)).toHaveLength(64)

    // Corrupt JSON, numeric UID, missing group ownerKey, and oversized blobs are safely ignored.
    const corruptKey = botHostKey('local', `corrupt-${bots++}`)
    localStorage.setItem(OPEN_BOT_ITEM_STORAGE_KEY, '{not-json')
    expect(
      renderHook(() => useBotItemWalk(pagedList().list, corruptKey)).result.current.uid
    ).toBeNull()

    const oversized = JSON.stringify({ [corruptKey]: { uid: 'x'.repeat(70_000) } })
    localStorage.setItem(OPEN_BOT_ITEM_STORAGE_KEY, oversized)
    expect(
      renderHook(() => useBotItemWalk(pagedList().list, botHostKey('local', `big-${bots++}`)))
        .result.current.uid
    ).toBeNull()

    const numKey = botHostKey('local', `num-${bots++}`)
    const groupKey = `group:${botHostKey('local', `g-${bots++}`)}`
    localStorage.setItem(
      OPEN_BOT_ITEM_STORAGE_KEY,
      JSON.stringify({
        [numKey]: { uid: '12345' },
        [groupKey]: { uid: 'uid-no-owner' }
      })
    )
    expect(renderHook(() => useBotItemWalk(pagedList().list, numKey)).result.current.uid).toBeNull()
    expect(
      renderHook(() => useBotItemWalk(pagedList().list, groupKey)).result.current.uid
    ).toBeNull()

    // Throwing localStorage degrades gracefully to in-session state.
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const safe = renderHook(() =>
      useBotItemWalk(pagedList().list, botHostKey('local', `safe-${bots++}`))
    )
    expect(safe.result.current.uid).toBeNull()
    act(() => safe.result.current.open('uid-mem'))
    expect(safe.result.current.uid).toBe('uid-mem')
  })

  it('invalidates prior saved old/A on an unresolved explicit group switch + close (P1-1)', async () => {
    const groupKey = `group:${botHostKey('local', `p1-1-${bots++}`)}`
    const ownerA = botHostKey('local', 'bot-a')
    localStorage.setItem(
      OPEN_BOT_ITEM_STORAGE_KEY,
      JSON.stringify({ [groupKey]: { uid: 'uid-old', ownerKey: ownerA } })
    )

    // Cold launch with a pending explicit chip request skips cold hydration.
    const hook = renderHook(() =>
      useBotItemWalk(pagedList().list, groupKey, { skipColdRestore: true })
    )
    expect(hook.result.current.uid).toBeNull()
    expect(hook.result.current.coldPhase).toBeNull()

    // Explicit switch to uid-new before any owner resolves must immediately invalidate old/A on disk.
    act(() => hook.result.current.open('uid-new'))
    expect(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY)).toBeNull()

    // Closing the unresolved switch leaves disk clean across restart.
    act(() => hook.result.current.close())
    expect(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY)).toBeNull()
    hook.unmount()

    const restarted = await freshWalkModule()
    expect(
      renderHook(() => restarted.useBotItemWalk(pagedList().list, groupKey)).result.current.uid
    ).toBeNull()
    expect(telemetryTrack).not.toHaveBeenCalled()
  })

  it('preserves another window’s newer selection on late missing cleanup and stale owner repair (P1-2)', async () => {
    const botKey = botHostKey('local', `p1-2-bot-${bots++}`)
    localStorage.setItem(
      OPEN_BOT_ITEM_STORAGE_KEY,
      JSON.stringify({ [botKey]: { uid: 'uid-old' } })
    )

    const winA = await freshWalkModule()
    const winB = await freshWalkModule()

    // Window A starts cold-restoring uid-old; Window B selects uid-new; Window A resolves missing.
    const hookA = renderHook(() => winA.useBotItemWalk(pagedList().list, botKey))
    expect(hookA.result.current.uid).toBe('uid-old')

    const hookB = renderHook(() => winB.useBotItemWalk(pagedList().list, botKey))
    act(() => hookB.result.current.open('uid-new'))
    expect(JSON.parse(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY) ?? '{}')).toEqual({
      [botKey]: { uid: 'uid-new' }
    })

    act(() => hookA.result.current.settleColdRestore('missing'))
    expect(hookA.result.current.uid).toBeNull()
    expect(JSON.parse(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY) ?? '{}')).toEqual({
      [botKey]: { uid: 'uid-new' }
    })

    // Same CAS protection for stale automatic group owner repair during cold restore.
    const groupKey = `group:${botHostKey('local', `p1-2-group-${bots++}`)}`
    const ownerA = botHostKey('local', 'bot-a')
    const ownerB = botHostKey('local', 'bot-b')
    const ownerC = botHostKey('local', 'bot-c')
    localStorage.setItem(
      OPEN_BOT_ITEM_STORAGE_KEY,
      JSON.stringify({ [groupKey]: { uid: 'uid-old', ownerKey: ownerA } })
    )
    const gA = renderHook(() => winA.useBotItemWalk(pagedList().list, groupKey))
    const gB = renderHook(() => winB.useBotItemWalk(pagedList().list, groupKey))
    act(() => gB.result.current.open('uid-new', ownerC))
    act(() => gA.result.current.setOwnerKey('uid-old', ownerB))
    expect(JSON.parse(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY) ?? '{}')).toEqual({
      [groupKey]: { uid: 'uid-new', ownerKey: ownerC }
    })
  })

  it('preserves cold_pending phase and latest reassigned owner B across mid-load remount (P1-3)', () => {
    const groupKey = `group:${botHostKey('local', `p1-3-${bots++}`)}`
    const ownerA = botHostKey('local', 'bot-a')
    const ownerB = botHostKey('local', 'bot-b')
    localStorage.setItem(
      OPEN_BOT_ITEM_STORAGE_KEY,
      JSON.stringify({ [groupKey]: { uid: 'uid-1', ownerKey: ownerA } })
    )

    const first = renderHook(() => useBotItemWalk(pagedList().list, groupKey))
    expect(first.result.current.coldPhase).toBe('cold_pending')
    expect(first.result.current.ownerKey).toBe(ownerA)

    // Same-host reassignment A -> B arrives before shown settles.
    act(() => first.result.current.setOwnerKey('uid-1', ownerB))
    expect(first.result.current.ownerKey).toBe(ownerB)
    expect(JSON.parse(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY) ?? '{}')).toEqual({
      [groupKey]: { uid: 'uid-1', ownerKey: ownerB }
    })

    // Unmount and remount mid-load: keeps cold_pending and latest ownerKey B (never stale A).
    first.unmount()
    const remounted = renderHook(() => useBotItemWalk(pagedList().list, groupKey))
    expect(remounted.result.current.uid).toBe('uid-1')
    expect(remounted.result.current.coldPhase).toBe('cold_pending')
    expect(remounted.result.current.ownerKey).toBe(ownerB)

    // Settling shown preserves owner B, updates phase to settled, and emits telemetry once.
    act(() => remounted.result.current.settleColdRestore('shown'))
    expect(remounted.result.current.coldPhase).toBe('settled')
    expect(remounted.result.current.ownerKey).toBe(ownerB)
    expect(telemetryTrack).toHaveBeenCalledTimes(1)
    expect(telemetryTrack).toHaveBeenCalledWith('bot_item_restore_outcome', {
      panel: 'group',
      result: 'shown'
    })
    expect(botItemRestoreOutcomeSchema.safeParse(telemetryTrack.mock.calls[0]?.[1]).success).toBe(
      true
    )

    // Warm remount after settling does not re-emit or re-enter cold phase.
    remounted.unmount()
    const warm = renderHook(() => useBotItemWalk(pagedList().list, groupKey))
    expect(warm.result.current.uid).toBe('uid-1')
    expect(warm.result.current.coldPhase).toBeNull()
    act(() => warm.result.current.settleColdRestore('shown'))
    expect(telemetryTrack).toHaveBeenCalledTimes(1)
  })

  it('defers on offline/read_failed, retries on reconnect without double-reporting, and cancels on deliberate nav (P2-4)', () => {
    const hostId = 'runtime:env-reconnect' as const
    const botKey = botHostKey(hostId, `p2-4-${bots++}`)
    localStorage.setItem(OPEN_BOT_ITEM_STORAGE_KEY, JSON.stringify({ [botKey]: { uid: 'uid-2' } }))
    setBotHostListing({
      hosts: [
        { hostId: 'local', state: 'live' },
        { hostId, state: 'offline' }
      ],
      updateNeeded: []
    })

    const { result } = renderHook(() => {
      const walk = useBotItemWalk(pagedList().list, botKey)
      useColdRestoreReconnect(hostId, walk)
      return walk
    })
    expect(result.current.coldPhase).toBe('cold_pending')

    // Offline defers to Home, keeps disk hint, and reports once.
    act(() => result.current.settleColdRestore('offline'))
    expect(result.current.uid).toBeNull()
    expect(result.current.coldPhase).toBe('cold_deferred')
    expect(JSON.parse(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY) ?? '{}')).toEqual({
      [botKey]: { uid: 'uid-2' }
    })
    expect(telemetryTrack).toHaveBeenCalledTimes(1)
    expect(telemetryTrack).toHaveBeenCalledWith('bot_item_restore_outcome', {
      panel: 'bot',
      result: 'offline'
    })

    // Reconnect WITHOUT remount retries automatically and settling shown emits NO second event.
    act(() =>
      setBotHostListing({
        hosts: [
          { hostId: 'local', state: 'live' },
          { hostId, state: 'live' }
        ],
        updateNeeded: []
      })
    )
    expect(result.current.uid).toBe('uid-2')
    expect(result.current.coldPhase).toBe('cold_pending')
    act(() => result.current.settleColdRestore('shown'))
    expect(result.current.coldPhase).toBe('settled')
    expect(telemetryTrack).toHaveBeenCalledTimes(1)

    // Deliberate navigation while deferred cancels reconnect retry.
    const navKey = botHostKey(hostId, `p2-4-nav-${bots++}`)
    localStorage.setItem(
      OPEN_BOT_ITEM_STORAGE_KEY,
      JSON.stringify({ [navKey]: { uid: 'uid-old' } })
    )
    setBotHostListing({
      hosts: [
        { hostId: 'local', state: 'live' },
        { hostId, state: 'offline' }
      ],
      updateNeeded: []
    })
    const nav = renderHook(() => {
      const walk = useBotItemWalk(pagedList().list, navKey)
      useColdRestoreReconnect(hostId, walk)
      return walk
    })
    act(() => nav.result.current.settleColdRestore('offline'))
    expect(nav.result.current.coldPhase).toBe('cold_deferred')
    act(() => nav.result.current.open('uid-deliberate'))
    expect(nav.result.current.coldPhase).toBeNull()
    act(() =>
      setBotHostListing({
        hosts: [
          { hostId: 'local', state: 'live' },
          { hostId, state: 'live' }
        ],
        updateNeeded: []
      })
    )
    expect(nav.result.current.uid).toBe('uid-deliberate')

    // Transient read_failed retains disk, retries on remount, and never emits a second event.
    telemetryTrack.mockClear()
    const flakyKey = botHostKey('local', `p2-4-flaky-${bots++}`)
    localStorage.setItem(
      OPEN_BOT_ITEM_STORAGE_KEY,
      JSON.stringify({ [flakyKey]: { uid: 'uid-flaky' } })
    )
    const flaky = renderHook(() => useBotItemWalk(pagedList().list, flakyKey))
    act(() => flaky.result.current.settleColdRestore('read_failed'))
    expect(flaky.result.current.uid).toBeNull()
    expect(flaky.result.current.coldPhase).toBe('cold_deferred')
    expect(telemetryTrack).toHaveBeenCalledTimes(1)
    flaky.unmount()

    const retryMount = renderHook(() => useBotItemWalk(pagedList().list, flakyKey))
    expect(retryMount.result.current.uid).toBe('uid-flaky')
    expect(retryMount.result.current.coldPhase).toBe('cold_pending')
    act(() => retryMount.result.current.settleColdRestore('shown'))
    expect(retryMount.result.current.coldPhase).toBe('settled')
    expect(telemetryTrack).toHaveBeenCalledTimes(1)
  })
})
