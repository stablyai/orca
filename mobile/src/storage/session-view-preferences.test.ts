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
  sessionViewOverridesKey,
  updateSessionViewOverride
} from './session-view-preferences'

const asyncStorage = vi.hoisted(() => {
  const values = new Map<string, string>()
  return {
    values,
    storage: {
      getItem: async (key: string) => values.get(key) ?? null,
      setItem: async (key: string, value: string) => {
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
  read?: (keys: readonly string[]) => PageDeviceStoreRead
  write?: (ops: readonly { key: string; value: string | null }[]) => PageDeviceStoreWriteResult
}): { store: PageDeviceStore; rows: Map<string, string> } {
  const rows = options?.rows ?? new Map<string, string>()
  const store: PageDeviceStore = {
    available: () => true,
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
  asyncStorage.values.clear()
  publishPageDeviceStore(null)
})

describe('session view overrides storage', () => {
  it('refuses writes while a computer page cannot read its device-store row, while still displaying AsyncStorage', async () => {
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

    // Reading still falls back to AsyncStorage so tabs and rollback keep their stored view during an outage.
    const fallback = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect(fallback.loaded).toBe(true)
    expect([...fallback.overrides]).toEqual([['tab-1', 'chat']])

    await expect(
      updateSessionViewOverride(hostId, worktreeId, 'tab-1', 'terminal')
    ).rejects.toThrow('Session view overrides could not be read')

    // Neither store was mutated while the device-store row could not be read.
    expect(asyncStorage.values.get(asyncKey)).toBe(initialAsync)
    expect(rows.get(rowKey)).toBe(initialRow)

    // Once the hiccup clears, reading sees both choices and retrying persists cleanly without losing siblings.
    readUnavailable = false
    const recovered = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect(recovered.loaded).toBe(true)
    expect([...recovered.overrides]).toEqual([
      ['tab-1', 'chat'],
      ['tab-home', 'terminal']
    ])

    await updateSessionViewOverride(hostId, worktreeId, 'tab-1', 'terminal')
    const afterSave = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect(afterSave.loaded).toBe(true)
    expect([...afterSave.overrides]).toEqual([
      ['tab-home', 'terminal'],
      ['tab-1', 'terminal']
    ])
  })

  it('rejects without dirtying AsyncStorage when writing a held device-store row fails', async () => {
    const hostId = 'host-2'
    const worktreeId = 'wt-2'
    const asyncKey = sessionViewOverridesKey(hostId, worktreeId)
    const rowKey = draftStoreKey('sessionView', worktreeId, '')
    const initialAsync = JSON.stringify({ 'tab-1': 'chat' })
    const initialRow = encodeDeviceStoreValue(JSON.stringify({ 'tab-1': 'chat' }))
    asyncStorage.values.set(asyncKey, initialAsync)

    const { store, rows } = createComputerDeviceStore({
      rows: new Map([[rowKey, initialRow]]),
      write: () => ({ written: false, refusal: 'unavailable' })
    })
    publishPageDeviceStore(store)

    await expect(
      updateSessionViewOverride(hostId, worktreeId, 'tab-1', 'terminal')
    ).rejects.toThrow('Session view override could not be saved')

    expect(asyncStorage.values.get(asyncKey)).toBe(initialAsync)
    expect(rows.get(rowKey)).toBe(initialRow)
  })
})
