// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { botHostKey } from '../../../../../shared/bots/bot-host-key'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { BotItemGroups } from '../../../../../shared/bots/bot-item-groups'
import { botItemRestoreOutcomeSchema } from '../../../../../shared/telemetry/schemas/telemetry-native-feature-event-schemas'
import {
  OPEN_BOT_ITEM_STORAGE_KEY,
  resetBotItemWalkMemoryForTests,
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
  resetBotItemWalkMemoryForTests()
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
  it('persists on open, reopens after restart, and removes empty storage on close', () => {
    const botKey = botHostKey('local', 'account')
    const first = renderHook(() => useBotItemWalk(pagedList().list, botKey))
    act(() => first.result.current.open('uid-2'))
    expect(JSON.parse(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY) ?? '{}')).toEqual({
      [botKey]: { uid: 'uid-2' }
    })

    // Simulate restart: unmount and drop module memory.
    first.unmount()
    resetBotItemWalkMemoryForTests()

    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const restarted = renderHook(() => useBotItemWalk(pagedList().list, botKey))
    expect(restarted.result.current.uid).toBe('uid-2')
    expect(restarted.result.current.coldRestored).toBe(true)
    expect(restarted.result.current.place).toBeNull()
    expect(setItem).not.toHaveBeenCalled()

    act(() => restarted.result.current.close())
    expect(restarted.result.current.uid).toBeNull()
    expect(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY)).toBeNull()

    // Restart after closing stays on Home.
    restarted.unmount()
    resetBotItemWalkMemoryForTests()
    const afterClose = renderHook(() => useBotItemWalk(pagedList().list, botKey))
    expect(afterClose.result.current.uid).toBeNull()
    expect(telemetryTrack).not.toHaveBeenCalled()
  })

  it('keeps a session clear sentinel so a failed storage remove cannot resurrect on remount', () => {
    const botKey = botHostKey('local', 'refused-remove')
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

  it('isolates identical bare bot IDs across hosts, caps LRU at 64, and survives corrupt or throwing storage', () => {
    const localKey = botHostKey('local', 'shared-id')
    const remoteKey = botHostKey('runtime:env-1', 'shared-id')
    const a = renderHook(() => useBotItemWalk(pagedList().list, localKey))
    const b = renderHook(() => useBotItemWalk(pagedList().list, remoteKey))
    act(() => a.result.current.open('uid-local'))
    act(() => b.result.current.open('uid-remote'))
    a.unmount()
    b.unmount()
    resetBotItemWalkMemoryForTests()

    expect(renderHook(() => useBotItemWalk(pagedList().list, localKey)).result.current.uid).toBe(
      'uid-local'
    )
    expect(renderHook(() => useBotItemWalk(pagedList().list, remoteKey)).result.current.uid).toBe(
      'uid-remote'
    )

    // LRU cap: 65 distinct bots evicts the oldest entry.
    localStorage.clear()
    resetBotItemWalkMemoryForTests()
    for (let i = 0; i < 65; i++) {
      const hook = renderHook(() => useBotItemWalk(pagedList().list, botHostKey('local', `b-${i}`)))
      act(() => hook.result.current.open(`uid-${i}`))
      hook.unmount()
    }
    const stored: Record<string, unknown> = JSON.parse(
      localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY) ?? '{}'
    )
    expect(Object.keys(stored)).toHaveLength(64)
    expect(stored[botHostKey('local', 'b-0')]).toBeUndefined()
    expect(stored[botHostKey('local', 'b-64')]).toEqual({ uid: 'uid-64' })

    // Corrupt JSON, numeric UID, and missing group ownerKey are ignored safely.
    localStorage.setItem(OPEN_BOT_ITEM_STORAGE_KEY, '{not-json')
    resetBotItemWalkMemoryForTests()
    expect(
      renderHook(() => useBotItemWalk(pagedList().list, localKey)).result.current.uid
    ).toBeNull()

    const groupKey = `group:${botHostKey('local', 'g1')}`
    localStorage.setItem(
      OPEN_BOT_ITEM_STORAGE_KEY,
      JSON.stringify({
        [localKey]: { uid: '12345' },
        [groupKey]: { uid: 'uid-no-owner' }
      })
    )
    resetBotItemWalkMemoryForTests()
    expect(
      renderHook(() => useBotItemWalk(pagedList().list, localKey)).result.current.uid
    ).toBeNull()
    expect(
      renderHook(() => useBotItemWalk(pagedList().list, groupKey)).result.current.uid
    ).toBeNull()

    // Throwing localStorage degrades gracefully to in-session state.
    resetBotItemWalkMemoryForTests()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const safe = renderHook(() => useBotItemWalk(pagedList().list, localKey))
    expect(safe.result.current.uid).toBeNull()
    act(() => safe.result.current.open('uid-mem'))
    expect(safe.result.current.uid).toBe('uid-mem')
  })

  it('skips cold restore when a pending explicit open request is waiting', () => {
    const botKey = botHostKey('local', 'explicit-wins')
    localStorage.setItem(
      OPEN_BOT_ITEM_STORAGE_KEY,
      JSON.stringify({ [botKey]: { uid: 'uid-old' } })
    )
    const hook = renderHook(() =>
      useBotItemWalk(pagedList().list, botKey, { skipColdRestore: true })
    )
    expect(hook.result.current.uid).toBeNull()
    expect(hook.result.current.coldRestored).toBe(false)
    act(() => hook.result.current.open('uid-explicit'))
    expect(JSON.parse(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY) ?? '{}')).toEqual({
      [botKey]: { uid: 'uid-explicit' }
    })
    expect(telemetryTrack).not.toHaveBeenCalled()
  })

  it('emits bot_item_restore_outcome once on cold restore, 0 on warm remount, and retains hint on read_failed', () => {
    const botKey = botHostKey('local', 'telemetry-bot')
    localStorage.setItem(OPEN_BOT_ITEM_STORAGE_KEY, JSON.stringify({ [botKey]: { uid: 'uid-2' } }))
    const cold = renderHook(() => useBotItemWalk(pagedList().list, botKey))
    expect(cold.result.current.coldRestored).toBe(true)

    act(() => cold.result.current.settleColdRestore('shown'))
    act(() => cold.result.current.settleColdRestore('shown'))
    expect(cold.result.current.coldRestored).toBe(false)
    expect(cold.result.current.uid).toBe('uid-2')
    expect(telemetryTrack).toHaveBeenCalledTimes(1)
    expect(telemetryTrack).toHaveBeenCalledWith('bot_item_restore_outcome', {
      panel: 'bot',
      result: 'shown'
    })
    expect(botItemRestoreOutcomeSchema.safeParse(telemetryTrack.mock.calls[0]?.[1]).success).toBe(
      true
    )

    // Warm remount does not re-emit.
    cold.unmount()
    const warm = renderHook(() => useBotItemWalk(pagedList().list, botKey))
    expect(warm.result.current.uid).toBe('uid-2')
    expect(warm.result.current.coldRestored).toBe(false)
    act(() => warm.result.current.settleColdRestore('shown'))
    expect(telemetryTrack).toHaveBeenCalledTimes(1)

    // Cold read_failed falls back to Home but retains the disk hint for a later mount.
    warm.unmount()
    resetBotItemWalkMemoryForTests()
    const failed = renderHook(() => useBotItemWalk(pagedList().list, botKey))
    act(() => failed.result.current.settleColdRestore('read_failed'))
    expect(failed.result.current.uid).toBeNull()
    expect(JSON.parse(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY) ?? '{}')).toEqual({
      [botKey]: { uid: 'uid-2' }
    })
    failed.unmount()

    // Later mount retries from the preserved hint.
    const retryMount = renderHook(() => useBotItemWalk(pagedList().list, botKey))
    expect(retryMount.result.current.uid).toBe('uid-2')
    expect(retryMount.result.current.coldRestored).toBe(true)
  })

  it('persists group ownerKey once and invalidates a stale pair when switching UID before owner resolves', () => {
    const groupKey = `group:${botHostKey('local', 'room-1')}`
    const ownerA = botHostKey('local', 'bot-a')
    const ownerB = botHostKey('local', 'bot-b')
    const hook = renderHook(() => useBotItemWalk(pagedList().list, groupKey))

    act(() => {
      hook.result.current.open('uid-1')
      hook.result.current.syncOwnerKey('uid-1', ownerA)
    })
    expect(JSON.parse(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY) ?? '{}')).toEqual({
      [groupKey]: { uid: 'uid-1', ownerKey: ownerA }
    })

    // Switching to uid-2 before its owner resolves clears the stale uid-1/ownerA pair on disk.
    act(() => {
      hook.result.current.open('uid-2')
      hook.result.current.syncOwnerKey('uid-2', null)
    })
    expect(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY)).toBeNull()

    // Once ownerB resolves, writes the new pair in one write.
    act(() => hook.result.current.syncOwnerKey('uid-2', ownerB))
    expect(JSON.parse(localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY) ?? '{}')).toEqual({
      [groupKey]: { uid: 'uid-2', ownerKey: ownerB }
    })
  })
})
