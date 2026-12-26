import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { createInMemoryAsyncStorage } from '../test-support/in-memory-async-storage'

const memory = vi.hoisted(
  (): { current: ReturnType<typeof createInMemoryAsyncStorage> | null } => ({ current: null })
)
const shellStorageRef = vi.hoisted((): { current: Readonly<Record<string, string>> | null } => ({
  current: null
}))

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage: create } =
    await import('../test-support/in-memory-async-storage')
  memory.current = create()
  return { default: memory.current }
})
vi.mock('../platform/shell-storage/shell-storage', () => ({
  useShellStorage: () => shellStorageRef.current
}))

import {
  TERMINAL_DISPLAY_MODES_STORAGE_KEY,
  clearTerminalDisplayModePreferences,
  ensureTerminalDisplayModesLoaded,
  isTerminalDesktopWidthSaved,
  mergeTerminalDisplayModesForHostArea,
  mergeTerminalDisplayModesForWorkspace,
  parseStoredTerminalDesktopWidthKeys,
  saveTerminalDisplayModeChoice,
  useSyncShellTerminalDisplayModes
} from './terminal-display-mode-preferences'
import { restoreSavedTerminalDesktopWidth } from '../terminal/session/streaming/terminal-display-mode-restore'

describe('terminal display mode preferences', () => {
  beforeEach(async () => {
    shellStorageRef.current = null
    clearTerminalDisplayModePreferences()
    await memory.current!.removeItem(TERMINAL_DISPLAY_MODES_STORAGE_KEY)
  })

  it('persists Desktop width per host, worktree, and tab and clears it on auto', async () => {
    await saveTerminalDisplayModeChoice('h1', 'wt1', 'tab1', 'desktop')
    await saveTerminalDisplayModeChoice('h1', 'wt1', 'tab2', 'desktop')

    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab1')).toBe(true)
    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab2')).toBe(true)
    expect(isTerminalDesktopWidthSaved('h2', 'wt1', 'tab1')).toBe(false)
    expect(isTerminalDesktopWidthSaved('h1', 'wt2', 'tab1')).toBe(false)
    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab3')).toBe(false)

    await saveTerminalDisplayModeChoice('h1', 'wt1', 'tab1', 'auto')
    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab1')).toBe(false)
    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab2')).toBe(true)

    clearTerminalDisplayModePreferences()
    await ensureTerminalDisplayModesLoaded()
    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab1')).toBe(false)
    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab2')).toBe(true)
  })

  it('merges concurrent sibling updates without dropping another tab', async () => {
    await memory.current!.setItem(
      TERMINAL_DISPLAY_MODES_STORAGE_KEY,
      JSON.stringify(['h1\0wt1\0tab-a'])
    )
    await Promise.all([
      saveTerminalDisplayModeChoice('h1', 'wt1', 'tab-b', 'desktop'),
      saveTerminalDisplayModeChoice('h1', 'wt1', 'tab-c', 'desktop')
    ])

    const stored = parseStoredTerminalDesktopWidthKeys(
      await memory.current!.getItem(TERMINAL_DISPLAY_MODES_STORAGE_KEY)
    )
    expect(stored).toEqual(['h1\0wt1\0tab-a', 'h1\0wt1\0tab-b', 'h1\0wt1\0tab-c'])
  })

  it('re-applies saved Desktop width once per subscription including passive desktop mode', async () => {
    await saveTerminalDisplayModeChoice('h1', 'wt1', 'tab1', 'desktop')
    clearTerminalDisplayModePreferences()

    const sendRequest = vi.fn(async () => ({ ok: true as const, result: { mode: 'desktop' } }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restoreSavedTerminalDesktopWidth only calls sendRequest on client.
    const client = { sendRequest } as unknown as Parameters<
      typeof restoreSavedTerminalDesktopWidth
    >[0]['client']

    // Unsaved tab: no request.
    restoreSavedTerminalDesktopWidth({
      client,
      handle: 'term-1',
      hostId: 'h1',
      worktreeId: 'wt1',
      tabId: 'tab-unsaved',
      displayMode: 'auto',
      isCurrent: () => true,
      restoredRef: { current: false }
    })
    await ensureTerminalDisplayModesLoaded()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sendRequest).not.toHaveBeenCalled()

    // Unmounted/stale stream: no request.
    restoreSavedTerminalDesktopWidth({
      client,
      handle: 'term-1',
      hostId: 'h1',
      worktreeId: 'wt1',
      tabId: 'tab1',
      displayMode: 'auto',
      isCurrent: () => false,
      restoredRef: { current: false }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sendRequest).not.toHaveBeenCalled()

    // Saved desktop + host reports passive desktop + stream current: re-pins once.
    const restoredRef = { current: false }
    restoreSavedTerminalDesktopWidth({
      client,
      handle: 'term-1',
      hostId: 'h1',
      worktreeId: 'wt1',
      tabId: 'tab1',
      displayMode: 'desktop',
      deviceToken: 'dev-1',
      isCurrent: () => true,
      restoredRef
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(restoredRef.current).toBe(true)
    expect(sendRequest).toHaveBeenCalledTimes(1)
    expect(sendRequest).toHaveBeenCalledWith('terminal.setDisplayMode', {
      terminal: 'term-1',
      mode: 'desktop',
      client: { id: 'dev-1', type: 'mobile' }
    })

    // Second call on the same subscription does not re-send.
    restoreSavedTerminalDesktopWidth({
      client,
      handle: 'term-1',
      hostId: 'h1',
      worktreeId: 'wt1',
      tabId: 'tab1',
      displayMode: 'auto',
      deviceToken: 'dev-1',
      isCurrent: () => true,
      restoredRef
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sendRequest).toHaveBeenCalledTimes(1)
  })

  it('adopts cross-WebView shell storage refreshes on already-hydrated pages without reverting local toggles', async () => {
    let tree: ReactTestRenderer | null = null
    function Harness() {
      useSyncShellTerminalDisplayModes()
      return null
    }
    const initialSnapshot = JSON.stringify(['h1\0wt1\0tab1'])
    shellStorageRef.current = { [TERMINAL_DISPLAY_MODES_STORAGE_KEY]: initialSnapshot }
    act(() => {
      tree = create(createElement(Harness))
    })
    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab1')).toBe(true)

    // Another WebView updates shell storage after this page is already hydrated.
    const refreshedSnapshot = JSON.stringify(['h1\0wt1\0tab2'])
    shellStorageRef.current = { [TERMINAL_DISPLAY_MODES_STORAGE_KEY]: refreshedSnapshot }
    act(() => {
      tree?.update(createElement(Harness))
    })
    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab1')).toBe(false)
    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab2')).toBe(true)

    // Re-delivering the same shell snapshot after a local toggle must not revert it.
    await saveTerminalDisplayModeChoice('h1', 'wt1', 'tab2', 'auto')
    shellStorageRef.current = { [TERMINAL_DISPLAY_MODES_STORAGE_KEY]: refreshedSnapshot }
    act(() => {
      tree?.update(createElement(Harness))
    })
    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab2')).toBe(false)

    act(() => tree?.unmount())
  })

  it('merges workspace display-mode writes against the native mirror without clobbering or resurrecting other workspaces', () => {
    // Page B already pinned h1/wt-b/tab-b and unpinned h1/wt-b/tab-old in the native mirror.
    const existing = JSON.stringify(['h1\0wt-a\0tab-a1', 'h1\0wt-b\0tab-b'])
    // Stale Page A saves a new pin on wt-a while still carrying old wt-b state.
    const incomingAdd = JSON.stringify([
      'h1\0wt-a\0tab-a1',
      'h1\0wt-a\0tab-a2',
      'h1\0wt-b\0tab-old'
    ])
    expect(
      JSON.parse(mergeTerminalDisplayModesForWorkspace(existing, incomingAdd, 'h1', 'wt-a') ?? '[]')
    ).toEqual(['h1\0wt-b\0tab-b', 'h1\0wt-a\0tab-a1', 'h1\0wt-a\0tab-a2'])

    // Unpinning all wt-a tabs removes only wt-a entries and preserves wt-b.
    const incomingRemove = JSON.stringify(['h1\0wt-b\0tab-old'])
    expect(
      JSON.parse(
        mergeTerminalDisplayModesForWorkspace(existing, incomingRemove, 'h1', 'wt-a') ?? '[]'
      )
    ).toEqual(['h1\0wt-b\0tab-b'])

    expect(mergeTerminalDisplayModesForWorkspace(null, null, 'h1', 'wt-a')).toBeNull()
  })

  it('merges host-area writes using validated scopes without overwriting sibling workspaces or other hosts', async () => {
    const existing = JSON.stringify(['h1\0wt-a\0tab-a1', 'h1\0wt-b\0tab-b1', 'h2\0wt-x\0tab-x1'])
    await memory.current!.setItem(
      TERMINAL_DISPLAY_MODES_STORAGE_KEY,
      JSON.stringify(['h1\0wt-a\0tab-a1'])
    )
    await saveTerminalDisplayModeChoice('h1', 'wt-a', 'tab-a2', 'desktop')
    const addPayload = await memory.current!.getItem(TERMINAL_DISPLAY_MODES_STORAGE_KEY)
    expect(
      JSON.parse(mergeTerminalDisplayModesForHostArea(existing, addPayload, 'h1') ?? '[]')
    ).toEqual(['h1\0wt-a\0tab-a1', 'h1\0wt-b\0tab-b1', 'h2\0wt-x\0tab-x1', 'h1\0wt-a\0tab-a2'])

    // Clearing Auto on wt-a removes only wt-a entries and leaves wt-b and h2 intact.
    clearTerminalDisplayModePreferences()
    await memory.current!.setItem(
      TERMINAL_DISPLAY_MODES_STORAGE_KEY,
      JSON.stringify(['h1\0wt-a\0tab-a1'])
    )
    await saveTerminalDisplayModeChoice('h1', 'wt-a', 'tab-a1', 'auto')
    const removePayload = await memory.current!.getItem(TERMINAL_DISPLAY_MODES_STORAGE_KEY)
    expect(
      JSON.parse(mergeTerminalDisplayModesForHostArea(existing, removePayload, 'h1') ?? '[]')
    ).toEqual(['h1\0wt-b\0tab-b1', 'h2\0wt-x\0tab-x1'])

    // Cross-host scoped payloads are refused.
    const crossHostPayload = JSON.stringify({
      scopes: [{ hostId: 'h2', worktreeId: 'wt-x' }],
      keys: []
    })
    expect(mergeTerminalDisplayModesForHostArea(existing, crossHostPayload, 'h1')).toBe(existing)

    // Legacy plain-array payloads update only the current host and preserve other hosts.
    const legacyPayload = JSON.stringify(['h1\0wt-c\0tab-c1'])
    expect(
      JSON.parse(mergeTerminalDisplayModesForHostArea(existing, legacyPayload, 'h1') ?? '[]')
    ).toEqual(['h2\0wt-x\0tab-x1', 'h1\0wt-c\0tab-c1'])
  })

  it('applies per-key deltas so stale sibling pages in the same workspace keep each other pins', () => {
    const existing = JSON.stringify(['h1\0wt1\0tab-a', 'h1\0wt2\0tab-other'])
    const staleAdd = JSON.stringify({
      scopes: [{ hostId: 'h1', worktreeId: 'wt1' }],
      deltas: [
        { key: 'h1\0wt1\0tab-b', mode: 'desktop' },
        { key: 'h1\0wt2\0tab-rogue', mode: 'desktop' },
        { key: 'h2\0wt9\0tab-rogue', mode: 'desktop' }
      ],
      keys: ['h1\0wt1\0tab-b']
    })
    expect(
      JSON.parse(mergeTerminalDisplayModesForWorkspace(existing, staleAdd, 'h1', 'wt1') ?? '[]')
    ).toEqual(['h1\0wt1\0tab-a', 'h1\0wt2\0tab-other', 'h1\0wt1\0tab-b'])
    expect(
      JSON.parse(mergeTerminalDisplayModesForHostArea(existing, staleAdd, 'h1') ?? '[]')
    ).toEqual(['h1\0wt1\0tab-a', 'h1\0wt2\0tab-other', 'h1\0wt1\0tab-b'])

    const withBoth = JSON.stringify(['h1\0wt1\0tab-a', 'h1\0wt1\0tab-b', 'h1\0wt2\0tab-other'])
    const staleClear = JSON.stringify({
      scopes: [{ hostId: 'h1', worktreeId: 'wt1' }],
      deltas: [
        { key: 'h1\0wt1\0tab-b', mode: 'auto' },
        { key: 'h1\0wt2\0tab-other', mode: 'auto' }
      ],
      keys: []
    })
    expect(
      JSON.parse(mergeTerminalDisplayModesForWorkspace(withBoth, staleClear, 'h1', 'wt1') ?? '[]')
    ).toEqual(['h1\0wt1\0tab-a', 'h1\0wt2\0tab-other'])
    expect(
      JSON.parse(mergeTerminalDisplayModesForHostArea(withBoth, staleClear, 'h1') ?? '[]')
    ).toEqual(['h1\0wt1\0tab-a', 'h1\0wt2\0tab-other'])
  })
})
