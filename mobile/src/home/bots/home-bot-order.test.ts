import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as HomeBotOrderModule from './home-bot-order'
import type { GroupedHomeBotOrderRow, HomeBotOrderRow } from './home-bot-order'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } = await import('../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

const STORAGE_KEY = 'orca:home-bot-order:v1'

function botRow(
  id: string,
  key: string,
  installationId?: string
): Extract<HomeBotOrderRow, { kind: 'bot' }> {
  return {
    key,
    kind: 'bot',
    ...(installationId ? { installationId } : {}),
    bot: { id }
  }
}

function groupedBotRow(
  id: string,
  key: string,
  placeKey: string,
  hostLabel: string,
  installationId?: string
): GroupedHomeBotOrderRow {
  return {
    ...botRow(id, key, installationId),
    placeKey,
    hostLabel
  }
}

beforeEach(async () => {
  const { default: storage } = await import('@react-native-async-storage/async-storage')
  await storage.removeItem(STORAGE_KEY)
})

function storeRaw(pinnedKeys: string[], customOrderKeys: string[]): string {
  return JSON.stringify({ v: 1, pinnedKeys, customOrderKeys })
}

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
      botRow('urgent', 'host-a:bot-urgent'),
      botRow('recent', 'host-a:bot-recent'),
      botRow('pinned-1', 'host-a:bot-pinned-1'),
      botRow('new', 'host-a:bot-new'),
      botRow('pinned-2', 'host-a:bot-pinned-2')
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

  it('preserves pin and manual order when a computer switches between direct and relayed routes', async () => {
    const { store } = await openStore()
    const directRows = [
      botRow('b1', 'host-1\nlocal\nbot:b1', 'inst-mac'),
      botRow('b2', 'host-1\nlocal\nbot:b2', 'inst-mac'),
      botRow('b3', 'host-1\nlocal\nbot:b3', 'inst-mac')
    ]
    const relayedRows = [
      botRow('b1', 'install:inst-mac\nbot:b1', 'inst-mac'),
      botRow('b2', 'install:inst-mac\nbot:b2', 'inst-mac'),
      botRow('b3', 'install:inst-mac\nbot:b3', 'inst-mac')
    ]

    const order = {
      pinnedKeys: [store.homeBotOrderKey(directRows[2]!)],
      customOrderKeys: [
        store.homeBotOrderKey(directRows[1]!),
        store.homeBotOrderKey(directRows[0]!)
      ]
    }

    const directView = store.partitionHomeBotRows(directRows, order)
    const relayedView = store.partitionHomeBotRows(relayedRows, order)

    expect(directView.pinnedRows.map((row) => row.key)).toEqual(['host-1\nlocal\nbot:b3'])
    expect(relayedView.pinnedRows.map((row) => row.key)).toEqual(['install:inst-mac\nbot:b3'])
    expect(relayedView.unpinnedRows.map((row) => row.key)).toEqual([
      'install:inst-mac\nbot:b2',
      'install:inst-mac\nbot:b1'
    ])
  })

  it('migrates saved fallback pins and order when an installation ID appears', async () => {
    const fallbackRows = [
      botRow('b1', 'host-1\nlocal\nbot:b1'),
      botRow('b2', 'host-1\nlocal\nbot:b2'),
      botRow('b3', 'host-1\nlocal\nbot:b3')
    ]
    const { store, storage } = await openStore(
      storeRaw(['host-1\nlocal\nbot:b3'], ['host-1\nlocal\nbot:b2', 'host-1\nlocal\nbot:b1'])
    )
    const identifiedRows = fallbackRows.map((row) => ({ ...row, installationId: 'inst-mac' }))

    expect(store.migrateHomeBotOrderKeys(identifiedRows, store.getHomeBotOrderSnapshot())).toEqual({
      pinnedKeys: ['install:inst-mac\nbot:b3'],
      customOrderKeys: ['install:inst-mac\nbot:b2', 'install:inst-mac\nbot:b1']
    })
    const directView = store.partitionHomeBotRows(identifiedRows, store.getHomeBotOrderSnapshot())
    expect(directView.pinnedRows.map((row) => row.bot.id)).toEqual(['b3'])
    expect(directView.unpinnedRows.map((row) => row.bot.id)).toEqual(['b2', 'b1'])

    await store.migrateHomeBotOrderForRows(identifiedRows)
    const relayedRows = identifiedRows.map((row) => ({
      ...row,
      key: store.homeBotOrderKey(row)
    }))
    const relayedView = store.partitionHomeBotRows(relayedRows, store.getHomeBotOrderSnapshot())
    expect(relayedView.pinnedRows.map((row) => row.bot.id)).toEqual(['b3'])
    expect(relayedView.unpinnedRows.map((row) => row.bot.id)).toEqual(['b2', 'b1'])
    expect(store.parseHomeBotOrder(await storage.getItem(STORAGE_KEY))).toEqual(
      store.getHomeBotOrderSnapshot()
    )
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

  it('keeps computer section order fixed when reordering rows inside a lower computer section', async () => {
    const { store } = await openStore()
    const a1 = groupedBotRow('a1', 'comp-a:a1', 'comp-a', 'Computer A', 'inst-a')
    const a2 = groupedBotRow('a2', 'comp-a:a2', 'comp-a', 'Computer A', 'inst-a')
    const b1 = groupedBotRow('b1', 'comp-b:b1', 'comp-b', 'Computer B', 'inst-b')
    const b2 = groupedBotRow('b2', 'comp-b:b2', 'comp-b', 'Computer B', 'inst-b')
    const rows = [a1, a2, b1, b2]

    await store.reorderUnpinnedHomeBots([store.homeBotOrderKey(b2), store.homeBotOrderKey(b1)])
    const afterReorderB = store.groupUnpinnedHomeBotRowsByComputer(
      rows,
      store.getHomeBotOrderSnapshot()
    )
    expect(afterReorderB.map((section) => section.placeKey)).toEqual(['comp-a', 'comp-b'])
    expect(afterReorderB.map((section) => section.rows.map((row) => row.key))).toEqual([
      ['comp-a:a1', 'comp-a:a2'],
      ['comp-b:b2', 'comp-b:b1']
    ])

    await store.reorderUnpinnedHomeBots([store.homeBotOrderKey(a2), store.homeBotOrderKey(a1)])
    const afterReorderA = store.groupUnpinnedHomeBotRowsByComputer(
      rows,
      store.getHomeBotOrderSnapshot()
    )
    expect(afterReorderA.map((section) => section.placeKey)).toEqual(['comp-a', 'comp-b'])
    expect(afterReorderA.map((section) => section.rows.map((row) => row.key))).toEqual([
      ['comp-a:a2', 'comp-a:a1'],
      ['comp-b:b2', 'comp-b:b1']
    ])

    await store.setHomeBotPinned(store.homeBotOrderKey(a1), true)
    const afterPinA1 = store.groupUnpinnedHomeBotRowsByComputer(
      rows,
      store.getHomeBotOrderSnapshot()
    )
    expect(afterPinA1.map((section) => section.placeKey)).toEqual(['comp-a', 'comp-b'])
    expect(afterPinA1.map((section) => section.rows.map((row) => row.key))).toEqual([
      ['comp-a:a2'],
      ['comp-b:b2', 'comp-b:b1']
    ])
  })

  it('expands Feed past three rows when more than three bots are pinned', async () => {
    const { store } = await openStore()
    const rows = [
      botRow('1', 'bot-1'),
      botRow('2', 'bot-2'),
      botRow('3', 'bot-3'),
      botRow('4', 'bot-4'),
      botRow('5', 'bot-5')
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
    await first.store.setHomeBotPinned('host-a:bot-2', true)
    await first.store.setHomeBotPinned('host-a:bot-1', true)
    await first.store.reorderPinnedHomeBots(['host-a:bot-1', 'host-a:bot-2'])
    await first.store.reorderUnpinnedHomeBots(['host-a:bot-4', 'host-a:bot-3'])

    const raw = await first.storage.getItem(STORAGE_KEY)
    expect(raw).not.toBeNull()

    const reloaded = await openStore(raw ?? undefined)
    expect(reloaded.store.parseHomeBotOrder(await reloaded.storage.getItem(STORAGE_KEY))).toEqual({
      pinnedKeys: ['host-a:bot-1', 'host-a:bot-2'],
      customOrderKeys: ['host-a:bot-4', 'host-a:bot-3']
    })

    await reloaded.store.setHomeBotPinned('host-a:bot-1', false)
    await reloaded.store.setHomeBotPinned('host-a:bot-2', false)
    expect(
      reloaded.store.parseHomeBotOrder(await reloaded.storage.getItem(STORAGE_KEY)).pinnedKeys
    ).toEqual([])
  })

  it('keeps an already-pinned bot pinned and merges new pins during a slow initial read', async () => {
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
    // Before hydration resolves, tapping "Pin" on a bot already saved as pinned must not unpin it.
    const samePinWrite = store.setHomeBotPinned('host-a:saved-pin', true)
    const newPinWrite = store.setHomeBotPinned('host-a:new-pin', true)
    getItemSpy.mockRestore()
    releaseRead?.()
    await Promise.all([samePinWrite, newPinWrite])

    expect(store.parseHomeBotOrder(await storage.getItem(STORAGE_KEY))).toEqual({
      pinnedKeys: ['host-a:saved-pin', 'host-a:new-pin'],
      customOrderKeys: ['host-a:bot-b', 'host-a:bot-a']
    })
  })

  it('preserves strict request order across slow hydration, slow storage writes, and post-hydration taps', async () => {
    vi.resetModules()
    const { default: storage } = await import('@react-native-async-storage/async-storage')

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

    let releaseFirstWrite: (() => void) | undefined
    let markFirstWriteStarted: (() => void) | undefined
    const firstWriteStarted = new Promise<void>((resolve) => {
      markFirstWriteStarted = resolve
    })
    let writeCount = 0
    const realSetItem = storage.setItem.bind(storage)
    const setItemSpy = vi.spyOn(storage, 'setItem').mockImplementation((key, value) => {
      writeCount += 1
      if (writeCount === 1) {
        markFirstWriteStarted?.()
        return new Promise<void>((resolve, reject) => {
          releaseFirstWrite = () => {
            void realSetItem(key, value).then(resolve, reject)
          }
        })
      }
      return realSetItem(key, value)
    })

    const store = await import('./home-bot-order')
    const pinA = store.setHomeBotPinned('host-a:bot-a', true)
    const pinB = store.setHomeBotPinned('host-a:bot-b', true)

    getItemSpy.mockRestore()
    releaseRead?.()
    // Hydration is now ready, Pin A's write is in flight, and Pin B is still queued behind it.
    await firstWriteStarted

    const pinBAgain = store.setHomeBotPinned('host-a:bot-b', true)
    const unpinB = store.setHomeBotPinned('host-a:bot-b', false)

    setItemSpy.mockRestore()
    releaseFirstWrite?.()
    await Promise.all([pinA, pinB, pinBAgain, unpinB])

    const expected = {
      pinnedKeys: ['host-a:bot-a'],
      customOrderKeys: []
    }
    expect(store.getHomeBotOrderSnapshot()).toEqual(expected)
    expect(store.parseHomeBotOrder(await storage.getItem(STORAGE_KEY))).toEqual(expected)
  })

  it('does not re-pin an unpinned bot when a stale pinned reorder runs behind a slow write', async () => {
    const { store, storage } = await openStore(
      JSON.stringify({
        v: 1,
        pinnedKeys: ['host-a:bot-a', 'host-a:bot-b', 'host-a:bot-c'],
        customOrderKeys: []
      })
    )

    let releaseFirstWrite: (() => void) | undefined
    let markFirstWriteStarted: (() => void) | undefined
    const firstWriteStarted = new Promise<void>((resolve) => {
      markFirstWriteStarted = resolve
    })
    let writeCount = 0
    const realSetItem = storage.setItem.bind(storage)
    const setItemSpy = vi.spyOn(storage, 'setItem').mockImplementation((key, value) => {
      writeCount += 1
      if (writeCount === 1) {
        markFirstWriteStarted?.()
        return new Promise<void>((resolve, reject) => {
          releaseFirstWrite = () => {
            void realSetItem(key, value).then(resolve, reject)
          }
        })
      }
      return realSetItem(key, value)
    })

    const unpinA = store.setHomeBotPinned('host-a:bot-a', false)
    const staleReorder = store.reorderPinnedHomeBots([
      'host-a:bot-a',
      'host-a:bot-c',
      'host-a:bot-b'
    ])

    await firstWriteStarted
    setItemSpy.mockRestore()
    releaseFirstWrite?.()
    await Promise.all([unpinA, staleReorder])

    const expected = {
      pinnedKeys: ['host-a:bot-c', 'host-a:bot-b'],
      customOrderKeys: []
    }
    expect(store.getHomeBotOrderSnapshot()).toEqual(expected)
    expect(store.parseHomeBotOrder(await storage.getItem(STORAGE_KEY))).toEqual(expected)
    expect(
      store.reorderPinnedBotKeys(
        ['host-a:bot-b', 'offline:bot-x', 'host-a:bot-c'],
        ['host-a:bot-a', 'host-a:bot-c', 'host-a:bot-b']
      )
    ).toEqual(['host-a:bot-c', 'offline:bot-x', 'host-a:bot-b'])
  })

  it('refuses to overwrite saved preferences after an initial read failure and recovers on next read', async () => {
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

    const realGetItem = storage.getItem.bind(storage)
    let failReads = true
    const getItemSpy = vi.spyOn(storage, 'getItem').mockImplementation((key) => {
      if (failReads) {
        return Promise.reject(new Error('storage busy'))
      }
      return realGetItem(key)
    })

    const store = await import('./home-bot-order')
    await Promise.resolve()
    const writeSpy = vi.spyOn(storage, 'setItem')
    // Storage is still failing: pin must not wipe previously persisted pins or order.
    await expect(store.setHomeBotPinned('host-a:new-pin', true)).resolves.toBe(false)
    await expect(store.reorderPinnedHomeBots(['host-a:saved-pin'])).resolves.toBe(false)
    await expect(store.reorderUnpinnedHomeBots(['host-a:bot-a'])).resolves.toBe(false)
    expect(writeSpy).not.toHaveBeenCalled()
    expect(store.parseHomeBotOrder(await realGetItem(STORAGE_KEY))).toEqual({
      pinnedKeys: ['host-a:saved-pin'],
      customOrderKeys: ['host-a:bot-b', 'host-a:bot-a']
    })

    // Once storage recovers, the next pin re-reads first and merges onto the saved preferences.
    failReads = false
    await store.setHomeBotPinned('host-a:new-pin', true)
    getItemSpy.mockRestore()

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
