import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as HomeBotOrderModule from './home-bot-order'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } = await import('../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

const STORAGE_KEY = 'orca:home-bot-order:v1'

beforeEach(async () => {
  const { default: storage } = await import('@react-native-async-storage/async-storage')
  await storage.removeItem(STORAGE_KEY)
})

async function openStore(savedRaw?: string): Promise<{
  store: typeof HomeBotOrderModule
  storage: typeof import('@react-native-async-storage/async-storage').default
}> {
  vi.resetModules()
  const { default: storage } = await import('@react-native-async-storage/async-storage')
  if (savedRaw !== undefined) {
    await storage.setItem(STORAGE_KEY, savedRaw)
  }
  const store: typeof HomeBotOrderModule = await import('./home-bot-order')
  await store.reloadHomeBotOrder()
  return { store, storage }
}

describe('home bot pin and reorder state', () => {
  it('locks pinned bots above unpinned bots and keeps manual order ahead of newly added bots', async () => {
    const { store } = await openStore()
    const rows = [
      { key: 'host-a:bot-urgent' },
      { key: 'host-a:bot-recent' },
      { key: 'host-a:bot-pinned-1' },
      { key: 'host-a:bot-new' },
      { key: 'host-a:bot-pinned-2' }
    ]

    const { pinnedRows, unpinnedRows } = store.partitionHomeBotRows(rows, {
      pinnedKeys: ['host-a:bot-pinned-2', 'host-a:deleted-bot', 'host-a:bot-pinned-1'],
      customOrderKeys: ['host-a:bot-recent', 'host-a:removed-bot', 'host-a:bot-urgent']
    })

    expect(pinnedRows.map((row) => row.key)).toEqual(['host-a:bot-pinned-2', 'host-a:bot-pinned-1'])
    expect(unpinnedRows.map((row) => row.key)).toEqual([
      'host-a:bot-recent',
      'host-a:bot-urgent',
      'host-a:bot-new'
    ])
  })

  it('merges a single section reorder without moving hidden or other-computer bots', async () => {
    const { store } = await openStore()

    expect(
      store.mergeZoneOrder(
        ['mac:bot-1', 'mac:bot-2', 'server:bot-1', 'server:bot-2'],
        ['server:bot-2', 'server:bot-1']
      )
    ).toEqual(['mac:bot-1', 'mac:bot-2', 'server:bot-2', 'server:bot-1'])

    expect(
      store.mergeZoneOrder(
        ['mac:bot-1', 'offline:bot-x', 'mac:bot-2'],
        ['mac:bot-2', 'mac:bot-new', 'mac:bot-1']
      )
    ).toEqual(['mac:bot-2', 'offline:bot-x', 'mac:bot-new', 'mac:bot-1'])
  })

  it('expands Feed past three rows when more than three bots are pinned', async () => {
    const { store } = await openStore()
    const rows = [
      { key: 'bot-1' },
      { key: 'bot-2' },
      { key: 'bot-3' },
      { key: 'bot-4' },
      { key: 'bot-5' }
    ]

    const result = store.selectFeedHomeBotRows(
      rows,
      {
        pinnedKeys: ['bot-5', 'bot-3', 'bot-4', 'bot-2'],
        customOrderKeys: []
      },
      3
    )

    expect(result.shownRows.map((row) => row.key)).toEqual(['bot-5', 'bot-3', 'bot-4', 'bot-2'])
    expect([...result.pinnedKeys]).toEqual(['bot-5', 'bot-3', 'bot-4', 'bot-2'])
    expect(result.hasMore).toBe(true)
  })

  it('persists pin and reorder changes across reloads and removes the key when cleared', async () => {
    const first = await openStore()
    await first.store.toggleHomeBotPin('host-a:bot-2')
    await first.store.toggleHomeBotPin('host-a:bot-1')
    await first.store.reorderPinnedHomeBots(['host-a:bot-1', 'host-a:bot-2'])
    await first.store.reorderUnpinnedHomeBots(['host-a:bot-4', 'host-a:bot-3'])

    const raw = await first.storage.getItem(STORAGE_KEY)
    expect(raw).not.toBeNull()

    const reloaded = await openStore(raw ?? undefined)
    expect(reloaded.store.parseHomeBotOrder(await reloaded.storage.getItem(STORAGE_KEY))).toEqual({
      pinnedKeys: ['host-a:bot-1', 'host-a:bot-2'],
      customOrderKeys: ['host-a:bot-4', 'host-a:bot-3']
    })

    await reloaded.store.toggleHomeBotPin('host-a:bot-1')
    await reloaded.store.toggleHomeBotPin('host-a:bot-2')
    expect(
      reloaded.store.parseHomeBotOrder(await reloaded.storage.getItem(STORAGE_KEY)).pinnedKeys
    ).toEqual([])
  })

  it('merges a cold-launch pin with saved storage instead of overwriting before hydration completes', async () => {
    vi.resetModules()
    const { default: storage } = await import('@react-native-async-storage/async-storage')
    await storage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        v: 1,
        pinnedKeys: ['host-a:saved-pin'],
        customOrderKeys: ['host-a:bot-b', 'host-a:bot-a']
      })
    )

    let releaseRead: (() => void) | undefined
    const realGetItem = storage.getItem.bind(storage)
    const getItemSpy = vi.spyOn(storage, 'getItem').mockImplementation(
      (key) =>
        new Promise((resolve, reject) => {
          releaseRead = () => {
            void realGetItem(key).then(resolve, reject)
          }
        })
    )

    const store = await import('./home-bot-order')
    const pinWrite = store.toggleHomeBotPin('host-a:new-pin')
    getItemSpy.mockRestore()
    releaseRead?.()
    await pinWrite

    expect(store.parseHomeBotOrder(await storage.getItem(STORAGE_KEY))).toEqual({
      pinnedKeys: ['host-a:saved-pin', 'host-a:new-pin'],
      customOrderKeys: ['host-a:bot-b', 'host-a:bot-a']
    })
  })

  it('falls back to empty state on corrupt persisted JSON', async () => {
    const { store } = await openStore('{not-valid-json')
    expect(store.parseHomeBotOrder('{not-valid-json')).toEqual({
      pinnedKeys: [],
      customOrderKeys: []
    })
    expect(store.parseHomeBotOrder(JSON.stringify({ pinnedKeys: ['', 42, 'a', 'a'] }))).toEqual({
      pinnedKeys: ['a'],
      customOrderKeys: []
    })
  })
})
