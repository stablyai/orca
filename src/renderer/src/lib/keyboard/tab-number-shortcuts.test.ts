import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as PhoneContinuation from '@/lib/bots/phone-continuation'
import { useAppStore } from '@/store/index'
import { markHydratedBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { applyWebSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/snapshots/snapshot-api'
import {
  ENV,
  LEAF_ID,
  WT,
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { activateTabNumberShortcut } from './tab-number-shortcuts'

const { recordDesktopLocalTabPick } = vi.hoisted(() => ({
  recordDesktopLocalTabPick: vi.fn()
}))
vi.mock('@/lib/pane-manager/pane-focus/focus-terminal-tab-surface', () => ({
  focusTerminalTabSurface: vi.fn()
}))
vi.mock('@/lib/bots/phone-continuation', async (importOriginal) => ({
  ...(await importOriginal<typeof PhoneContinuation>()),
  recordDesktopLocalTabPick
}))

const snapshot = makeSnapshot(
  [
    {
      type: 'terminal',
      id: `shell::${LEAF_ID}`,
      parentTabId: 'shell',
      leafId: LEAF_ID,
      title: 'Shell',
      status: 'ready',
      terminal: 'term-1',
      isActive: false
    },
    {
      type: 'file',
      id: 'editor',
      title: 'a.txt',
      filePath: '/worktree/a.txt',
      relativePath: 'a.txt',
      language: 'plaintext',
      isDirty: false,
      isActive: true
    },
    {
      type: 'browser',
      id: 'browser',
      browserWorkspaceId: 'workspace',
      browserPageId: 'page',
      title: 'Docs',
      url: 'https://example.org',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      isActive: false
    }
  ],
  {
    activeTabId: 'editor',
    activeTabType: 'file',
    tabGroups: [
      { id: 'host-group-1', activeTabId: 'editor', tabOrder: ['shell', 'editor', 'browser'] }
    ]
  }
)

beforeEach(() => {
  recordDesktopLocalTabPick.mockClear()
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call: async () => ({ ok: true }) } } })
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: WT,
    activeWorkspaceExecutionHostId: `runtime:${ENV}`
  })
  useAppStore.setState((state) => applyWebSessionTabsSnapshot(state, snapshot, ENV))
})

afterEach(() => {
  const initial = useAppStore.getInitialState()
  markHydratedBrowserPageHandles(initial.remoteBrowserPageHandlesByPageId)
  useAppStore.setState(initial, true)
  resetWebSessionTabsSyncTestState()
  vi.unstubAllGlobals()
})

it.each([
  { index: 0, type: 'terminal' },
  { index: 2, type: 'browser' }
])(
  'keeps the newer editor selection when a remote $type activation arrives',
  async ({ index, type }) => {
    activateTabNumberShortcut(index)
    expect(useAppStore.getState().activeTabType).toBe(type)
    expect(recordDesktopLocalTabPick).toHaveBeenLastCalledWith(WT)
    activateTabNumberShortcut(1)
    expect(useAppStore.getState().activeTabType).toBe('editor')
    expect(recordDesktopLocalTabPick).toHaveBeenCalledTimes(2)

    await vi.dynamicImportSettled()
    useAppStore.setState((state) =>
      applyWebSessionTabsSnapshot(state, { ...snapshot, snapshotVersion: 2 }, ENV)
    )
    const state = useAppStore.getState()
    const activeGroup = state.groupsByWorktree[WT]?.find(
      (group) => group.id === state.activeGroupIdByWorktree[WT]
    )
    expect(state.activeTabType).toBe('editor')
    expect(activeGroup?.activeTabId).toBe('editor')
  }
)
