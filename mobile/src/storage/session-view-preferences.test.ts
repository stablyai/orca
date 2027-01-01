import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeDeviceStoreValue } from '../device-store/device-store-value-codec'
import { draftStoreKey } from '../drafts/durable-draft-rows'
import {
  publishPageDeviceStore,
  type PageDeviceStore,
  type PageDeviceStoreRead,
  type PageDeviceStoreWriteResult
} from '../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  readSessionViewOverridesPreference,
  resetSessionViewOverridesForTests,
  sessionViewOverridesKey,
  updateSessionViewOverride
} from './session-view-preferences'

const asyncStorage = vi.hoisted(() => {
  const values = new Map<string, string>()
  let failGetItem = false
  let failSetItem = false
  return {
    values,
    setFailGetItem: (fail: boolean) => {
      failGetItem = fail
    },
    setFailSetItem: (fail: boolean) => {
      failSetItem = fail
    },
    storage: {
      getItem: async (key: string) => {
        if (failGetItem) {
          throw new Error('AsyncStorage read failed')
        }
        return values.get(key) ?? null
      },
      setItem: async (key: string, value: string) => {
        if (failSetItem) {
          throw new Error('AsyncStorage unavailable')
        }
        values.set(key, value)
      },
      removeItem: async (key: string) => {
        values.delete(key)
      }
    }
  }
})

vi.mock('@react-native-async-storage/async-storage', () => ({ default: asyncStorage.storage }))

function createComputerDeviceStore(options?: {
  rows?: Map<string, string>
  followOtherPages?: PageDeviceStore['followOtherPages']
  read?: (keys: readonly string[]) => PageDeviceStoreRead | Promise<PageDeviceStoreRead>
  write?: (
    ops: readonly { key: string; value: string | null }[]
  ) => PageDeviceStoreWriteResult | Promise<PageDeviceStoreWriteResult>
}): { store: PageDeviceStore; rows: Map<string, string> } {
  const rows = options?.rows ?? new Map<string, string>()
  const store: PageDeviceStore = {
    available: () => true,
    ...(options?.followOtherPages ? { followOtherPages: options.followOtherPages } : {}),
    read: async (_table, keys) =>
      options?.read
        ? options.read(keys)
        : { status: 'ok', values: keys.map((key) => rows.get(key) ?? null) },
    write: async (_table, ops) => {
      if (options?.write) {
        return options.write(ops)
      }
      for (const op of ops) {
        if (op.value === null) {
          rows.delete(op.key)
        } else {
          rows.set(op.key, op.value)
        }
      }
      return { written: true }
    }
  }
  return { store, rows }
}

afterEach(() => {
  vi.useRealTimers()
  resetSessionViewOverridesForTests()
  asyncStorage.setFailGetItem(false)
  asyncStorage.setFailSetItem(false)
  asyncStorage.values.clear()
  publishPageDeviceStore(null)
})

describe('session view overrides storage', () => {
  it('keeps pending writes off disk while a computer page cannot read its device-store row, then flushes on recovery without losing siblings', async () => {
    vi.useFakeTimers()
    const hostId = 'host-1'
    const worktreeId = 'wt-1'
    const asyncKey = sessionViewOverridesKey(hostId, worktreeId)
    const rowKey = draftStoreKey('sessionView', worktreeId, '')
    const initialAsync = JSON.stringify({ 'tab-1': 'chat' })
    const initialRow = encodeDeviceStoreValue(
      JSON.stringify({ 'tab-1': 'chat', 'tab-home': 'terminal' })
    )
    asyncStorage.values.set(asyncKey, initialAsync)

    let readUnavailable = true
    const { store, rows } = createComputerDeviceStore({
      rows: new Map([[rowKey, initialRow]]),
      read: (keys) =>
        readUnavailable
          ? { status: 'unavailable' }
          : { status: 'ok', values: keys.map((key) => rows.get(key) ?? null) }
    })
    publishPageDeviceStore(store)

    // Reading still falls back to AsyncStorage so tabs keep their stored view during an outage.
    const fallback = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect(fallback.loaded).toBe(true)
    expect([...fallback.overrides]).toEqual([['tab-1', 'chat']])

    await expect(
      updateSessionViewOverride(hostId, worktreeId, 'tab-1', 'terminal')
    ).rejects.toThrow('Session view overrides could not be read')

    // Neither store was mutated while the device-store row could not be read.
    expect(asyncStorage.values.get(asyncKey)).toBe(initialAsync)
    expect(rows.get(rowKey)).toBe(initialRow)

    // Once the hiccup clears, the scheduled retry merges with Home's sibling and writes both stores.
    readUnavailable = false
    await vi.advanceTimersByTimeAsync(250)

    expect(asyncStorage.values.get(asyncKey)).toBe(
      JSON.stringify({ 'tab-home': 'terminal', 'tab-1': 'terminal' })
    )
    const afterSave = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect(afterSave.loaded).toBe(true)
    expect([...afterSave.overrides]).toEqual([
      ['tab-home', 'terminal'],
      ['tab-1', 'terminal']
    ])
  })

  it('rejects without dirtying AsyncStorage when writing a held device-store row fails, then persists on retry', async () => {
    vi.useFakeTimers()
    const hostId = 'host-2'
    const worktreeId = 'wt-2'
    const asyncKey = sessionViewOverridesKey(hostId, worktreeId)
    const rowKey = draftStoreKey('sessionView', worktreeId, '')
    const initialAsync = JSON.stringify({ 'tab-1': 'chat' })
    const initialRow = encodeDeviceStoreValue(JSON.stringify({ 'tab-1': 'chat' }))
    asyncStorage.values.set(asyncKey, initialAsync)

    let writeUnavailable = true
    const { store, rows } = createComputerDeviceStore({
      rows: new Map([[rowKey, initialRow]]),
      write: (ops) => {
        if (writeUnavailable) {
          return { written: false, refusal: 'unavailable' }
        }
        for (const op of ops) {
          if (op.value === null) {
            rows.delete(op.key)
          } else {
            rows.set(op.key, op.value)
          }
        }
        return { written: true }
      }
    })
    publishPageDeviceStore(store)

    await expect(
      updateSessionViewOverride(hostId, worktreeId, 'tab-1', 'terminal')
    ).rejects.toThrow('Session view override could not be saved')

    expect(asyncStorage.values.get(asyncKey)).toBe(initialAsync)
    expect(rows.get(rowKey)).toBe(initialRow)

    writeUnavailable = false
    await vi.advanceTimersByTimeAsync(250)

    expect(asyncStorage.values.get(asyncKey)).toBe(JSON.stringify({ 'tab-1': 'terminal' }))
    const afterRetry = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect([...afterRetry.overrides]).toEqual([['tab-1', 'terminal']])
  })

  it('supersedes earlier pending toggles for a tab and flushes all latest choices once readable', async () => {
    vi.useFakeTimers()
    const hostId = 'host-3'
    const worktreeId = 'wt-3'
    const asyncKey = sessionViewOverridesKey(hostId, worktreeId)
    const rowKey = draftStoreKey('sessionView', worktreeId, '')
    const initialAsync = JSON.stringify({ 'tab-1': 'chat' })
    const initialRow = encodeDeviceStoreValue(
      JSON.stringify({ 'tab-1': 'chat', 'tab-home': 'terminal' })
    )
    asyncStorage.values.set(asyncKey, initialAsync)

    let readUnavailable = true
    const { store, rows } = createComputerDeviceStore({
      rows: new Map([[rowKey, initialRow]]),
      read: (keys) =>
        readUnavailable
          ? { status: 'unavailable' }
          : { status: 'ok', values: keys.map((key) => rows.get(key) ?? null) }
    })
    publishPageDeviceStore(store)

    await expect(
      updateSessionViewOverride(hostId, worktreeId, 'tab-1', 'terminal')
    ).rejects.toThrow('Session view overrides could not be read')
    await expect(updateSessionViewOverride(hostId, worktreeId, 'tab-1', 'chat')).rejects.toThrow(
      'Session view overrides could not be read'
    )
    await expect(updateSessionViewOverride(hostId, worktreeId, 'tab-2', 'chat')).rejects.toThrow(
      'Session view overrides could not be read'
    )

    expect(asyncStorage.values.get(asyncKey)).toBe(initialAsync)
    expect(rows.get(rowKey)).toBe(initialRow)

    readUnavailable = false
    const recovered = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect(recovered.loaded).toBe(true)
    expect([...recovered.overrides]).toEqual([
      ['tab-home', 'terminal'],
      ['tab-1', 'chat'],
      ['tab-2', 'chat']
    ])
    expect(asyncStorage.values.get(asyncKey)).toBe(
      JSON.stringify({ 'tab-home': 'terminal', 'tab-1': 'chat', 'tab-2': 'chat' })
    )
  })

  it('does not leave a committed device-store write pending when AsyncStorage throws', async () => {
    vi.useFakeTimers()
    const hostId = 'host-4'
    const worktreeId = 'wt-4'
    const rowKey = draftStoreKey('sessionView', worktreeId, '')
    const initialRow = encodeDeviceStoreValue(JSON.stringify({ 'tab-1': 'chat' }))
    const { store, rows } = createComputerDeviceStore({
      rows: new Map([[rowKey, initialRow]])
    })
    publishPageDeviceStore(store)
    asyncStorage.setFailSetItem(true)

    await updateSessionViewOverride(hostId, worktreeId, 'tab-1', 'terminal')

    // Home writes a newer choice for the same tab; no stale retry may clobber it.
    rows.set(rowKey, encodeDeviceStoreValue(JSON.stringify({ 'tab-1': 'chat' })))
    asyncStorage.setFailSetItem(false)
    await vi.advanceTimersByTimeAsync(15_000)

    const current = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect([...current.overrides]).toEqual([['tab-1', 'chat']])
  })

  it('catches a throwing device-store write, keeps reads non-throwing, and retries cleanly', async () => {
    vi.useFakeTimers()
    const hostId = 'host-5'
    const worktreeId = 'wt-5'
    const asyncKey = sessionViewOverridesKey(hostId, worktreeId)
    const rowKey = draftStoreKey('sessionView', worktreeId, '')
    const initialAsync = JSON.stringify({ 'tab-1': 'chat' })
    const initialRow = encodeDeviceStoreValue(JSON.stringify({ 'tab-1': 'chat' }))
    asyncStorage.values.set(asyncKey, initialAsync)

    let throwOnWrite = true
    const { store, rows } = createComputerDeviceStore({
      rows: new Map([[rowKey, initialRow]]),
      write: async (ops) => {
        if (throwOnWrite) {
          throw new Error('bridge write rejected')
        }
        for (const op of ops) {
          if (op.value === null) {
            rows.delete(op.key)
          } else {
            rows.set(op.key, op.value)
          }
        }
        return { written: true }
      }
    })
    publishPageDeviceStore(store)

    await expect(
      updateSessionViewOverride(hostId, worktreeId, 'tab-1', 'terminal')
    ).rejects.toThrow('bridge write rejected')
    expect(asyncStorage.values.get(asyncKey)).toBe(initialAsync)
    expect(rows.get(rowKey)).toBe(initialRow)

    // Reading while writes still throw must not reject and still surfaces the pending choice.
    const duringOutage = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect(duringOutage.loaded).toBe(true)
    expect([...duringOutage.overrides]).toEqual([['tab-1', 'terminal']])

    throwOnWrite = false
    await vi.advanceTimersByTimeAsync(250)
    expect(asyncStorage.values.get(asyncKey)).toBe(JSON.stringify({ 'tab-1': 'terminal' }))
  })

  it('coalesces a rapid toggle arriving mid-read into a single write of the latest pick', async () => {
    const hostId = 'host-6'
    const worktreeId = 'wt-6'
    const rowKey = draftStoreKey('sessionView', worktreeId, '')
    const initialRow = encodeDeviceStoreValue(JSON.stringify({ 'tab-1': 'chat' }))
    let markReadStarted!: () => void
    const readStarted = new Promise<void>((resolve) => {
      markReadStarted = resolve
    })
    let releaseRead: (() => void) | null = null
    let writeCount = 0
    const { store, rows } = createComputerDeviceStore({
      rows: new Map([[rowKey, initialRow]]),
      read: async (keys) => {
        if (!releaseRead) {
          markReadStarted()
          await new Promise<void>((resolve) => {
            releaseRead = resolve
          })
        }
        return { status: 'ok', values: keys.map((key) => rows.get(key) ?? null) }
      },
      write: (ops) => {
        writeCount += 1
        for (const op of ops) {
          if (op.value === null) {
            rows.delete(op.key)
          } else {
            rows.set(op.key, op.value)
          }
        }
        return { written: true }
      }
    })
    publishPageDeviceStore(store)

    const first = updateSessionViewOverride(hostId, worktreeId, 'tab-1', 'terminal')
    await readStarted
    const second = updateSessionViewOverride(hostId, worktreeId, 'tab-1', 'chat')
    releaseRead!()
    await Promise.all([first, second])

    expect(writeCount).toBe(1)
    const persisted = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect([...persisted.overrides]).toEqual([['tab-1', 'chat']])
  })

  it('keeps the device-store requirement when AsyncStorage.getItem rejects and the device store then disconnects', async () => {
    vi.useFakeTimers()
    const hostId = 'host-8'
    const worktreeId = 'wt-8'
    const asyncKey = sessionViewOverridesKey(hostId, worktreeId)
    const rowKey = draftStoreKey('sessionView', worktreeId, '')
    const initialRow = encodeDeviceStoreValue(JSON.stringify({ 'tab-1': 'chat' }))

    let storeAvailable = true
    const { store, rows } = createComputerDeviceStore({
      rows: new Map([[rowKey, initialRow]])
    })
    publishPageDeviceStore({ ...store, available: () => storeAvailable })
    asyncStorage.setFailGetItem(true)

    await expect(
      updateSessionViewOverride(hostId, worktreeId, 'tab-1', 'terminal')
    ).rejects.toThrow('Session view overrides could not be read')

    // AsyncStorage recovers while the device store is disconnected: must not drop pending via an AsyncStorage-only write.
    asyncStorage.setFailGetItem(false)
    storeAvailable = false
    await vi.advanceTimersByTimeAsync(250)
    expect(asyncStorage.values.get(asyncKey)).toBeUndefined()
    expect(rows.get(rowKey)).toBe(initialRow)

    // Once the device store returns, the pending choice flushes cleanly to both stores.
    storeAvailable = true
    await vi.advanceTimersByTimeAsync(1_000)
    const recovered = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect([...recovered.overrides]).toEqual([['tab-1', 'terminal']])
  })

  it('keeps Home page loaded=false during an unread outage while surfacing pending picks until recovery', async () => {
    vi.useFakeTimers()
    const hostId = 'host-7'
    const worktreeId = 'wt-7'
    const rowKey = draftStoreKey('sessionView', worktreeId, '')
    const initialRow = encodeDeviceStoreValue(JSON.stringify({ 'tab-other': 'chat' }))

    let readUnavailable = true
    const { store, rows } = createComputerDeviceStore({
      rows: new Map([[rowKey, initialRow]]),
      followOtherPages: () => () => {},
      read: (keys) =>
        readUnavailable
          ? { status: 'unavailable' }
          : { status: 'ok', values: keys.map((key) => rows.get(key) ?? null) }
    })
    publishPageDeviceStore(store)

    await expect(updateSessionViewOverride(hostId, worktreeId, 'tab-1', 'chat')).rejects.toThrow(
      'Session view overrides could not be read'
    )
    const unread = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect(unread.loaded).toBe(false)
    expect([...unread.overrides]).toEqual([['tab-1', 'chat']])

    readUnavailable = false
    await vi.advanceTimersByTimeAsync(250)
    const recovered = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect(recovered.loaded).toBe(true)
    expect([...recovered.overrides]).toEqual([
      ['tab-other', 'chat'],
      ['tab-1', 'chat']
    ])
  })
})
