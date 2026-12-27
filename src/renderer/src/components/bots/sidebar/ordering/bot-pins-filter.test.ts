// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FolderRow } from '../../folders/bot-sidebar-folders'
import {
  arrangePins,
  hydrateBotPins,
  isBotEntryPinned,
  readBotPins,
  setBotPinsOnly,
  toggleBotPin
} from './bot-pins'

const KEY = 'orca.botSidebarPins.v1'

vi.mock('sonner', () => ({
  toast: Object.assign(() => {}, { error: () => {} })
}))

type TestBot = { kind: 'bot'; id: string }

function bots(count: number): TestBot[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: 'bot' as const,
    id: `local/bot-${index + 1}`
  }))
}

function resetStorage(): void {
  hydrateBotPins()
  localStorage.clear()
  window.dispatchEvent(new StorageEvent('storage', { key: null }))
}

afterEach(() => {
  resetStorage()
})

describe('bot-pins Pinned only filter', () => {
  it('persists pinnedOnly, unfolds Pinned when enabled, preserves it across unpins, and reads legacy storage', () => {
    hydrateBotPins()
    localStorage.setItem(KEY, JSON.stringify({ keys: ['local/bot-2'], folded: true }))
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))

    expect(readBotPins()).toEqual({ keys: ['local/bot-2'], folded: true, pinnedOnly: false })

    expect(setBotPinsOnly(true)).toBe(true)
    expect(readBotPins()).toEqual({ keys: ['local/bot-2'], folded: false, pinnedOnly: true })
    expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')).toEqual({
      keys: ['local/bot-2'],
      folded: false,
      pinnedOnly: true
    })

    // Reloading from storage restores pinnedOnly.
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
    expect(readBotPins().pinnedOnly).toBe(true)

    // Unpinning while Pinned only is active keeps the filter on.
    expect(toggleBotPin('local/bot-2', false)).toBe(true)
    expect(readBotPins()).toEqual({ keys: [], folded: false, pinnedOnly: true })

    // Turning Pinned only off drops the optional field back to the compact storage format.
    expect(setBotPinsOnly(false)).toBe(true)
    expect(readBotPins()).toEqual({ keys: [], folded: false, pinnedOnly: false })
    expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')).toEqual({
      keys: [],
      folded: false
    })
  })

  it('hides unpinned bots when Pinned only is on, shrinks on unpin, and restores all bots when turned off', () => {
    const all = bots(8)

    // Pin two of eight bots and enable Pinned only -> only those two appear.
    const twoPinned = arrangePins(all, all, {
      keys: ['local/bot-5', 'local/bot-2'],
      folded: false,
      pinnedOnly: true
    })
    expect(twoPinned?.rows.map((row) => row.id)).toEqual(['local/bot-5', 'local/bot-2'])
    expect(twoPinned?.visible.map((row) => row.id)).toEqual(['local/bot-5', 'local/bot-2'])
    expect(twoPinned?.reached.map((row) => row.id)).toEqual(['local/bot-5', 'local/bot-2'])

    // Unpin one -> immediately shrinks to one.
    const onePinned = arrangePins(all, all, {
      keys: ['local/bot-2'],
      folded: false,
      pinnedOnly: true
    })
    expect(onePinned?.rows.map((row) => row.id)).toEqual(['local/bot-2'])

    // Unpin the last -> null (empty state handled by sidebar).
    expect(arrangePins(all, all, { keys: [], folded: false, pinnedOnly: true })).toBeNull()

    // Turn Pinned only off -> all eight appear with the pinned bot at the top.
    const restored = arrangePins(all, all, {
      keys: ['local/bot-2'],
      folded: false,
      pinnedOnly: false
    })
    expect(restored?.rows.map((row) => row.id)).toEqual([
      'local/bot-2',
      'local/bot-1',
      'local/bot-3',
      'local/bot-4',
      'local/bot-5',
      'local/bot-6',
      'local/bot-7',
      'local/bot-8'
    ])
  })

  it('includes members of pinned folders and excludes unpinned folders under Pinned only', () => {
    const [b1, b2, b3] = bots(3)
    const pinnedFolder: FolderRow<TestBot> = {
      kind: 'folder',
      id: 'folder:daily',
      folder: { id: 'daily', name: 'Daily', icon: 'Layers', folded: false, keys: [b1.id] },
      members: [b1]
    }
    const unpinnedFolder: FolderRow<TestBot> = {
      kind: 'folder',
      id: 'folder:other',
      folder: { id: 'other', name: 'Other', icon: 'Layers', folded: false, keys: [b2.id] },
      members: [b2]
    }
    const rows: (TestBot | FolderRow<TestBot>)[] = [pinnedFolder, b1, unpinnedFolder, b2, b3]
    const pinState = { keys: ['folder:daily'], folded: false, pinnedOnly: true }

    const arranged = arrangePins(rows, [b1, b2, b3], pinState)
    expect(arranged?.rows.map((row) => row.id)).toEqual(['folder:daily', 'local/bot-1'])
    expect(arranged?.reached.map((row) => row.id)).toEqual(['local/bot-1'])

    const folders = [pinnedFolder.folder, unpinnedFolder.folder]
    expect(isBotEntryPinned(b1.id, pinState, folders)).toBe(true)
    expect(isBotEntryPinned(b2.id, pinState, folders)).toBe(false)
    expect(isBotEntryPinned(b3.id, pinState, folders)).toBe(false)
  })
})
