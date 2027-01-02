// @vitest-environment happy-dom
import React, { useContext } from 'react'
import { act, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { workspaceRenameUnsupportedReason } from '@/lib/app-commands/workspace-rename-target'
import { useSidebarRevealUnavailableReason } from '@/components/sidebar/sidebar-reveal-target-state'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { createBotSidebarSearchIndex } from '#shared/bots/sidebar/bot-sidebar-search'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '#shared/bots/sidebar/bot-sidebar-view'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { BOT_FOLDER_KEY, notifyBotFolders } from '../../folders/bot-folder-preference'
import { FolderMenuContext } from '../../folders/BotFolderMenu'
import { BotFolderProvider } from '../../folders/BotFolderProvider'
import type { FolderRow } from '../../folders/bot-sidebar-folders'
import { BotSidebarFilterHint } from '../BotSidebarFilterHint'
import type { useBotSidebarList } from '../use-bot-sidebar-list'
import {
  arrangePins,
  hasPinnedSidebarEntry,
  hydrateBotPins,
  isBotEntryPinned,
  pausedSearchCandidates,
  readBotPins,
  setBotPinsOnly,
  toggleBotPin
} from './bot-pins'

const KEY = 'orca.botSidebarPins.v1'

vi.mock('sonner', () => ({
  toast: Object.assign(() => {}, { error: () => {} })
}))

type TestBot = { kind: 'bot'; id: string; bot: { name: string; paused: boolean } }

function bots(count: number, pausedIndexes: ReadonlySet<number> = new Set()): TestBot[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: 'bot' as const,
    id: `local/bot-${index + 1}`,
    bot: { name: `Bot ${index + 1}`, paused: pausedIndexes.has(index + 1) }
  }))
}

function resetStorage(): void {
  hydrateBotPins()
  localStorage.clear()
  window.dispatchEvent(new StorageEvent('storage', { key: null }))
  notifyBotFolders(null)
  publishBots([])
}

afterEach(() => {
  vi.restoreAllMocks()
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

  it('includes members of pinned folders, counts pinned empty folders, and excludes unpinned folders under Pinned only', () => {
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
    const emptyPinnedFolder: FolderRow<TestBot> = {
      kind: 'folder',
      id: 'folder:empty',
      folder: { id: 'empty', name: 'Empty', icon: 'Layers', folded: false, keys: [] },
      members: []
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

    // A pinned empty folder still counts as a pinned entry in the sidebar.
    expect(
      hasPinnedSidebarEntry([b2, b3], { keys: ['folder:empty'] }, [emptyPinnedFolder.folder])
    ).toBe(true)
    // A stale pin key matching neither saved entries nor visible folders does not.
    expect(
      hasPinnedSidebarEntry([b2, b3], { keys: ['local/deleted'] }, [unpinnedFolder.folder])
    ).toBe(false)
  })

  it('excludes unpinned paused bots from paused search matches while keeping paused bots in pinned folders', () => {
    const [pinnedPausedInFolder, unpinnedPaused, pinnedActive] = bots(3, new Set([1, 2]))
    const folders = [{ id: 'daily', keys: [pinnedPausedInFolder.id] }]
    const pinState = { keys: ['folder:daily', pinnedActive.id] }
    const all = [pinnedPausedInFolder, unpinnedPaused, pinnedActive]
    const shown = [pinnedActive]

    const searchPinnedOnly = createBotSidebarSearchIndex({
      shown,
      all: pausedSearchCandidates(shown, all, {
        hidePaused: true,
        pinnedOnly: true,
        pins: pinState,
        folders
      }),
      purposeOf: () => null
    })
    // Unpinned paused bot fails Pinned only, so it must not count as a hidden paused match.
    expect(searchPinnedOnly('Bot 2').hiddenPausedMatches).toBe(0)
    // Paused bot inside a pinned folder passes Pinned only, so it does count as a hidden paused match.
    expect(searchPinnedOnly('Bot 1').hiddenPausedMatches).toBe(1)

    const searchAll = createBotSidebarSearchIndex({
      shown,
      all: pausedSearchCandidates(shown, all, {
        hidePaused: true,
        pinnedOnly: false,
        pins: pinState,
        folders
      }),
      purposeOf: () => null
    })
    expect(searchAll('Bot 2').hiddenPausedMatches).toBe(1)
  })

  it('clears remaining visibility filters when Show all bots is clicked from the Pinned only empty state', () => {
    const setUi = vi.fn().mockResolvedValue(undefined)
    Object.assign(window, { api: { ...window.api, ui: { set: setUi } } })
    useAppStore.setState({
      botSidebarView: {
        ...DEFAULT_BOT_SIDEBAR_VIEW,
        hidePausedBots: true,
        hideSleepingBots: true
      },
      botsVisibleHostIds: ['local']
    })
    hydrateBotPins()
    setBotPinsOnly(true)

    const focusRef = { current: null }
    const { getByRole, unmount } = render(
      React.createElement(BotSidebarFilterHint, { focusRef, pinnedOnlyEmpty: true })
    )
    act(() => {
      getByRole('button', { name: 'Show all bots' }).click()
    })
    expect(readBotPins().pinnedOnly).toBe(false)
    expect(useAppStore.getState().botSidebarView.hidePausedBots).toBe(false)
    expect(useAppStore.getState().botSidebarView.hideSleepingBots).toBe(false)
    expect(useAppStore.getState().botsVisibleHostIds).toBeNull()
    unmount()
  })

  it('reports bot-unpinned for an open unpinned bot and updates immediately when folder membership changes', () => {
    const bot = makeTestBot({ id: 'alpha', hostId: 'local', folderWorkspaceId: 'home-alpha' })
    const home = makeFolderWorkspace({ id: 'home-alpha' })
    publishBots([bot])
    const currentSettings = useAppStore.getState().settings
    useAppStore.setState({
      activeView: 'terminal',
      activeWorkspaceKey: folderWorkspaceKey(home.id),
      activeWorktreeId: home.id,
      activeWorkspaceExecutionHostId: 'local',
      folderWorkspaces: [home],
      ...(currentSettings ? { settings: { ...currentSettings, botsEnabled: true } } : {}),
      botSidebarView: DEFAULT_BOT_SIDEBAR_VIEW
    })
    hydrateBotPins()
    toggleBotPin('folder:daily', true)
    setBotPinsOnly(true)

    const { result, unmount } = renderHook(() => useSidebarRevealUnavailableReason())
    expect(result.current).toBe('bot-unpinned')
    expect(workspaceRenameUnsupportedReason({ section: 'none', reason: 'bot-unpinned' })).toContain(
      'isn’t listed in the sidebar'
    )

    // Moving the open bot into the pinned folder immediately makes Reveal current available.
    act(() => {
      localStorage.setItem(
        BOT_FOLDER_KEY,
        JSON.stringify({
          folders: [
            {
              id: 'daily',
              name: 'Daily',
              icon: 'Layers',
              folded: false,
              keys: ['local/alpha']
            }
          ],
          loose: []
        })
      )
      notifyBotFolders(null)
    })
    expect(result.current).toBeNull()

    // Removing it from the pinned folder immediately restores bot-unpinned.
    act(() => {
      localStorage.setItem(
        BOT_FOLDER_KEY,
        JSON.stringify({
          folders: [{ id: 'daily', name: 'Daily', icon: 'Layers', folded: false, keys: [] }],
          loose: []
        })
      )
      notifyBotFolders(null)
    })
    expect(result.current).toBe('bot-unpinned')
    unmount()
  })

  it('restores focus to the visible search input when unpinning the last pinned bot from search results', () => {
    hydrateBotPins()
    toggleBotPin('local/alpha', true)
    setBotPinsOnly(true)
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frames.push(cb)
      return frames.length
    })
    let togglePin: ((id: string) => void) | undefined
    function CaptureMenu(): null {
      togglePin = useContext(FolderMenuContext)?.pins?.toggle
      return null
    }
    const listRef: React.RefObject<HTMLDivElement | null> = { current: null }
    const alphaEntry = {
      kind: 'bot' as const,
      id: 'local/alpha',
      bot: makeTestBot({ id: 'alpha', hostId: 'local', folderWorkspaceId: 'home-alpha' }),
      home: makeFolderWorkspace({ id: 'home-alpha' })
    }
    const emptyLayout = { folders: [], loose: [] }
    const fakeList: ReturnType<typeof useBotSidebarList> = {
      homeWorkers: [],
      arranged: [alphaEntry],
      showOrder: () => {},
      layout: emptyLayout,
      sharedLayout: emptyLayout,
      entries: [alphaEntry],
      rows: [alphaEntry],
      grouped: null,
      pinned: {
        listed: ['local/alpha'],
        own: new Set(['local/alpha']),
        folded: false,
        reached: [alphaEntry],
        topCount: 1,
        rows: [alphaEntry],
        visible: [alphaEntry]
      },
      pinnedOnly: true,
      hasPinnedEntries: true,
      shown: true,
      topCount: 1,
      folderOf: () => undefined,
      canPin: true,
      manual: true,
      facts: [],
      permissions: new Map(),
      savedIds: new Set()
    }
    const emptySelection: ReturnType<
      React.ComponentProps<typeof BotFolderProvider>['selectionForEntry']
    > = {
      isMultiSelected: false,
      isBatchSelection: false,
      onSelectionGesture: () => false,
      onContextMenuSelect: () => [],
      onClearSelection: () => {}
    }

    const { container, unmount } = render(
      React.createElement(
        BotFolderProvider,
        {
          enabled: true,
          list: fakeList,
          order: ['local/alpha'],
          savedEntries: [alphaEntry],
          selectionForEntry: () => emptySelection,
          listRef,
          endForReveal: () => {}
        },
        React.createElement(CaptureMenu),
        React.createElement(
          'div',
          null,
          React.createElement(
            'div',
            { 'data-bot-sidebar-search': 'single-row' },
            React.createElement('input', { type: 'search', 'aria-label': 'Search bots' })
          ),
          React.createElement(
            'div',
            { 'data-bot-sidebar-list-under-results': '', className: 'hidden' },
            React.createElement(
              'div',
              {
                ref: (node: HTMLDivElement | null) => {
                  listRef.current = node
                },
                'data-bot-sidebar-list': ''
              },
              React.createElement(
                'div',
                { 'data-bot-filter-hint': '' },
                React.createElement('button', { type: 'button' }, 'Show all bots')
              )
            )
          )
        )
      )
    )

    const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]')!
    const hiddenHintButton = container.querySelector<HTMLButtonElement>(
      '[data-bot-filter-hint] button'
    )!
    expect(document.activeElement).toBe(document.body)

    act(() => {
      togglePin?.('local/alpha')
      frames.splice(0).forEach((cb) => cb(performance.now()))
    })
    expect(document.activeElement).toBe(searchInput)
    expect(document.activeElement).not.toBe(hiddenHintButton)
    unmount()
  })
})
