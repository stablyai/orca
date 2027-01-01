import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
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
  sessionViewOverridesKey
} from '../storage/session-view-preferences'
import {
  useMobileSessionViewMode,
  type MobileSessionViewModeController
} from './use-mobile-session-view-mode'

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

const focusEffect = vi.hoisted(() => {
  let latest: (() => void | (() => void)) | null = null
  let cleanup: (() => void) | null = null
  return {
    register: (effect: () => void | (() => void)) => {
      latest = effect
    },
    trigger: () => {
      cleanup?.()
      cleanup = latest?.() ?? null
    },
    reset: () => {
      cleanup?.()
      cleanup = null
      latest = null
    }
  }
})

vi.mock('@react-native-async-storage/async-storage', () => ({ default: asyncStorage.storage }))
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react')
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      focusEffect.register(effect)
      useEffect(() => effect(), [effect])
    }
  }
})

function createComputerDeviceStore(options?: {
  rows?: Map<string, string>
  read?: (keys: readonly string[]) => PageDeviceStoreRead | Promise<PageDeviceStoreRead>
  write?: (
    ops: readonly { key: string; value: string | null }[]
  ) => PageDeviceStoreWriteResult | Promise<PageDeviceStoreWriteResult>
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

let renderer: ReactTestRenderer | undefined

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

function mountViewMode(hostId: string, worktreeId: string) {
  let controller!: MobileSessionViewModeController
  const Harness = (): null => {
    controller = useMobileSessionViewMode({ hostId, worktreeId })
    return null
  }
  act(() => {
    renderer = create(createElement(Harness))
  })
  return () => controller
}

afterEach(() => {
  vi.useRealTimers()
  resetSessionViewOverridesForTests()
  act(() => renderer?.unmount())
  renderer = undefined
  focusEffect.reset()
  asyncStorage.values.clear()
  publishPageDeviceStore(null)
})

describe('useMobileSessionViewMode', () => {
  it('keeps the chosen view during a transient device-store read hiccup and syncs both stores on retry', async () => {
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

    let readUnavailable = false
    const { store, rows } = createComputerDeviceStore({
      rows: new Map([[rowKey, initialRow]]),
      read: (keys) =>
        readUnavailable
          ? { status: 'unavailable' }
          : { status: 'ok', values: keys.map((key) => rows.get(key) ?? null) }
    })
    publishPageDeviceStore(store)

    const getController = mountViewMode(hostId, worktreeId)
    await flushMicrotasks()
    expect(getController().ready).toBe(true)
    expect(getController().isTabChatView('tab-1')).toBe(true)

    readUnavailable = true
    act(() => {
      getController().setTabView('tab-1', 'terminal')
    })
    await flushMicrotasks()

    // View must not jump back to chat while the device store is transiently unreadable.
    expect(getController().isTabChatView('tab-1')).toBe(false)
    // Neither store was mutated while the device-store row was unreadable (STA-43083).
    expect(asyncStorage.values.get(asyncKey)).toBe(initialAsync)
    expect(rows.get(rowKey)).toBe(initialRow)

    // Once the hiccup clears, the scheduled retry saves the choice without dropping Home's sibling.
    readUnavailable = false
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })

    expect(getController().isTabChatView('tab-1')).toBe(false)
    expect(asyncStorage.values.get(asyncKey)).toBe(
      JSON.stringify({ 'tab-home': 'terminal', 'tab-1': 'terminal' })
    )
    const persisted = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect([...persisted.overrides]).toEqual([
      ['tab-home', 'terminal'],
      ['tab-1', 'terminal']
    ])
  })

  it('keeps the chosen view past bounded retries during a prolonged outage and flushes on refocus after recovery', async () => {
    vi.useFakeTimers()
    const hostId = 'host-2'
    const worktreeId = 'wt-2'
    const asyncKey = sessionViewOverridesKey(hostId, worktreeId)
    const rowKey = draftStoreKey('sessionView', worktreeId, '')
    const initialAsync = JSON.stringify({ 'tab-1': 'chat' })
    const initialRow = encodeDeviceStoreValue(
      JSON.stringify({ 'tab-1': 'chat', 'tab-home': 'terminal' })
    )
    asyncStorage.values.set(asyncKey, initialAsync)

    let readUnavailable = false
    let readCallsDuringOutage = 0
    const { store, rows } = createComputerDeviceStore({
      rows: new Map([[rowKey, initialRow]]),
      read: (keys) => {
        if (readUnavailable) {
          readCallsDuringOutage += 1
          return { status: 'unavailable' }
        }
        return { status: 'ok', values: keys.map((key) => rows.get(key) ?? null) }
      }
    })
    publishPageDeviceStore(store)

    const getController = mountViewMode(hostId, worktreeId)
    await flushMicrotasks()
    expect(getController().isTabChatView('tab-1')).toBe(true)

    readUnavailable = true
    act(() => {
      getController().setTabView('tab-1', 'terminal')
    })
    // Advance well past all bounded retries (250 + 1000 + 3000 + 10000 ms).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })

    // View remains terminal, retries stopped after the bounded schedule, and disk stays untouched.
    expect(getController().isTabChatView('tab-1')).toBe(false)
    expect(readCallsDuringOutage).toBeGreaterThan(1)
    const readsAfterSchedule = readCallsDuringOutage
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(readCallsDuringOutage).toBe(readsAfterSchedule)
    expect(asyncStorage.values.get(asyncKey)).toBe(initialAsync)
    expect(rows.get(rowKey)).toBe(initialRow)

    // Remounting during the outage keeps the pending choice in view without jumping back.
    act(() => renderer?.unmount())
    const getRemountedController = mountViewMode(hostId, worktreeId)
    await flushMicrotasks()
    expect(getRemountedController().isTabChatView('tab-1')).toBe(false)

    // After recovery, returning focus flushes the pending override without losing Home's sibling.
    readUnavailable = false
    act(() => {
      focusEffect.trigger()
    })
    await flushMicrotasks()

    expect(getRemountedController().isTabChatView('tab-1')).toBe(false)
    expect(asyncStorage.values.get(asyncKey)).toBe(
      JSON.stringify({ 'tab-home': 'terminal', 'tab-1': 'terminal' })
    )
    const persisted = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect([...persisted.overrides]).toEqual([
      ['tab-home', 'terminal'],
      ['tab-1', 'terminal']
    ])
  })

  it('keeps a pending chat selection visible when remount hydration hits the read timeout', async () => {
    vi.useFakeTimers()
    const hostId = 'host-3'
    const worktreeId = 'wt-3'
    const rowKey = draftStoreKey('sessionView', worktreeId, '')
    const initialRow = encodeDeviceStoreValue(JSON.stringify({ 'tab-1': 'terminal' }))

    let mode: 'ok' | 'unavailable' | 'hang' = 'ok'
    let releaseHungRead: (() => void) | null = null
    const { store, rows } = createComputerDeviceStore({
      rows: new Map([[rowKey, initialRow]]),
      read: async (keys) => {
        if (mode === 'unavailable') {
          return { status: 'unavailable' }
        }
        if (mode === 'hang') {
          await new Promise<void>((resolve) => {
            releaseHungRead = resolve
          })
        }
        return { status: 'ok', values: keys.map((key) => rows.get(key) ?? null) }
      }
    })
    publishPageDeviceStore(store)

    const getController = mountViewMode(hostId, worktreeId)
    await flushMicrotasks()
    expect(getController().isTabChatView('tab-1')).toBe(false)

    mode = 'unavailable'
    act(() => {
      getController().setTabView('tab-1', 'chat')
    })
    await flushMicrotasks()
    expect(getController().isTabChatView('tab-1')).toBe(true)

    // Remount while the recovery read hangs past the 5s hydration timeout.
    mode = 'hang'
    act(() => renderer?.unmount())
    const getRemountedController = mountViewMode(hostId, worktreeId)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_500)
    })
    expect(getRemountedController().ready).toBe(true)
    expect(getRemountedController().isTabChatView('tab-1')).toBe(true)

    // Once the slow read finishes, both the mounted hook and storage agree on chat.
    mode = 'ok'
    releaseHungRead!()
    await flushMicrotasks()
    expect(getRemountedController().isTabChatView('tab-1')).toBe(true)
    const persisted = await readSessionViewOverridesPreference(hostId, worktreeId)
    expect([...persisted.overrides]).toEqual([['tab-1', 'chat']])
  })
})
