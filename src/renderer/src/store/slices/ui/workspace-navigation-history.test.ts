// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '../../types'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { makeFolderWorkspace } from '../../folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '../worktrees/worktree.test-fixture'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { registerSettingsLeaveGuard } from '../../../components/settings/page/settings-leave-guard'
import {
  appendHistoryEntry,
  canGoBackWorktreeHistory,
  canGoForwardWorktreeHistory,
  rewindHistoryIndexPastView,
  setWorktreeNavActivator,
  setWorktreeNavViewActivator,
  type WorktreeNavHistoryEntry
} from './workspace-navigation-history'

const REPO = 'repo-1'
const WT = `${REPO}::/tmp/wt`
const BOT = 'folder:bot-home'
const OTHER = 'folder:other'

function makeTab(
  worktreeId: string,
  id: string,
  contentType: Tab['contentType'] = 'terminal'
): Tab {
  return {
    id,
    entityId: id,
    groupId: `g:${worktreeId}`,
    worktreeId,
    contentType,
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function setWorkspaceTabs(
  store: ReturnType<typeof createTestStore>,
  worktreeId: string,
  tabs: Tab[],
  activeTabId: string | null
) {
  const groupId = `g:${worktreeId}`
  store.setState((s) => ({
    activeGroupIdByWorktree: { ...s.activeGroupIdByWorktree, [worktreeId]: groupId },
    groupsByWorktree: {
      ...s.groupsByWorktree,
      [worktreeId]: [{ id: groupId, worktreeId, activeTabId, tabOrder: tabs.map((t) => t.id) }]
    },
    unifiedTabsByWorktree: { ...s.unifiedTabsByWorktree, [worktreeId]: tabs }
  }))
}

function historyStore(entries: WorktreeNavHistoryEntry[] = [], stubActivateTab = true) {
  const activateTab = vi.fn<AppState['activateTab']>()
  const store = createTestStore()
  store.setState({
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'bot-home' }),
      makeFolderWorkspace({ id: 'other' })
    ],
    worktreesByRepo: { [REPO]: [makeWorktree({ id: WT, repoId: REPO })] },
    ...(stubActivateTab ? { activateTab } : {}),
    worktreeNavHistory: entries,
    worktreeNavHistoryIndex: entries.length - 1
  })
  return { store, activateTab }
}

describe('app navigation history', () => {
  afterEach(() => {
    setWorktreeNavActivator(null)
    setWorktreeNavViewActivator(null)
  })

  it('records Settings panes once each and rewinds past all of them on close', () => {
    let s: { worktreeNavHistory: WorktreeNavHistoryEntry[]; worktreeNavHistoryIndex: number } = {
      worktreeNavHistory: [OTHER],
      worktreeNavHistoryIndex: 0
    }
    s = appendHistoryEntry(s, { kind: 'settings', sectionId: 'general' })
    s = appendHistoryEntry(s, { kind: 'settings', sectionId: 'general' })
    s = appendHistoryEntry(s, { kind: 'settings', sectionId: 'appearance' })
    expect(s.worktreeNavHistory).toEqual([
      OTHER,
      { kind: 'settings', sectionId: 'general' },
      { kind: 'settings', sectionId: 'appearance' }
    ])
    const { store } = historyStore(s.worktreeNavHistory)
    expect(rewindHistoryIndexPastView(store.getState(), 'settings')).toBe(0)
  })

  it('replays workspace-tab entries across regular and folder workspaces, skipping removed ones', () => {
    const { store, activateTab } = historyStore([
      { kind: 'workspace-tab', worktreeId: WT, tabId: 'term-1' },
      { kind: 'workspace-tab', worktreeId: WT, tabId: 'browser-1' },
      { kind: 'workspace-tab', worktreeId: BOT, tabId: 'chat-1' },
      { kind: 'workspace-tab', worktreeId: 'folder:deleted', tabId: 'chat-2' },
      { kind: 'settings', sectionId: 'appearance' }
    ])
    const activate = vi.fn(() => true)
    const activateView = vi.fn()
    setWorktreeNavActivator(activate)
    setWorktreeNavViewActivator(activateView)

    store.getState().goBackWorktree()
    expect(activate).toHaveBeenLastCalledWith(BOT)
    expect(activateTab).toHaveBeenLastCalledWith('chat-1', { worktreeId: BOT })
    store.getState().goBackWorktree()
    expect(activate).toHaveBeenLastCalledWith(WT)
    expect(activateTab).toHaveBeenLastCalledWith('browser-1', { worktreeId: WT })
    store.getState().goBackWorktree()
    expect(activateTab).toHaveBeenLastCalledWith('term-1', { worktreeId: WT })
    store.getState().goForwardWorktree()
    store.getState().goForwardWorktree()
    store.getState().goForwardWorktree()
    expect(activateView).toHaveBeenLastCalledWith({ kind: 'settings', sectionId: 'appearance' })
    expect(store.getState().worktreeNavHistoryIndex).toBe(4)
  })

  it('skips same-workspace closed-tab entries while in terminal view, while keeping cross-workspace fallback', () => {
    const { store } = historyStore(
      [
        { kind: 'workspace-tab', worktreeId: WT, tabId: 'tab-1' },
        { kind: 'workspace-tab', worktreeId: WT, tabId: 'tab-2' },
        { kind: 'workspace-tab', worktreeId: WT, tabId: 'tab-3' }
      ],
      false
    )
    const tab1 = makeTab(WT, 'tab-1')
    const tab3 = makeTab(WT, 'tab-3')
    store.setState({ activeView: 'terminal', activeWorktreeId: WT })
    setWorkspaceTabs(store, WT, [tab1, tab3], 'tab-3')
    const activate = vi.fn(() => true)
    setWorktreeNavActivator(activate)

    // tab-2 is closed in the active workspace, so Back skips straight to tab-1.
    store.getState().goBackWorktree()
    expect(store.getState().worktreeNavHistoryIndex).toBe(0)
    expect(store.getState().groupsByWorktree[WT]?.[0]?.activeTabId).toBe('tab-1')

    // Forward skips closed tab-2 straight back to tab-3.
    expect(canGoForwardWorktreeHistory(store.getState())).toBe(true)
    store.getState().goForwardWorktree()
    expect(store.getState().worktreeNavHistoryIndex).toBe(2)
    expect(store.getState().groupsByWorktree[WT]?.[0]?.activeTabId).toBe('tab-3')

    // When tab-1 is also closed, no live same-workspace step remains.
    setWorkspaceTabs(store, WT, [tab3], 'tab-3')
    expect(canGoBackWorktreeHistory(store.getState())).toBe(false)
  })

  it('routes Back/Forward in Settings through the leave guard before moving worktreeNavHistoryIndex', async () => {
    const { store } = historyStore([
      WT,
      { kind: 'settings', sectionId: 'general' },
      { kind: 'settings', sectionId: 'source-control' }
    ])
    store.setState({ activeView: 'settings', worktreeNavHistoryIndex: 1 })
    const activate = vi.fn(() => true)
    const activateView = vi.fn()
    setWorktreeNavActivator(activate)
    setWorktreeNavViewActivator(activateView)

    let allowLeave = false
    const unregister = registerSettingsLeaveGuard(async () => allowLeave)
    try {
      // Vetoing Back (exiting Settings) keeps index and does not activate WT.
      store.getState().goBackWorktree()
      await Promise.resolve()
      expect(store.getState().worktreeNavHistoryIndex).toBe(1)
      expect(activate).not.toHaveBeenCalled()

      // Vetoing Forward (switching Settings panes) keeps index and does not invoke viewActivator.
      store.getState().goForwardWorktree()
      await Promise.resolve()
      expect(store.getState().worktreeNavHistoryIndex).toBe(1)
      expect(activateView).not.toHaveBeenCalled()

      // Approving Forward moves index and replays the target Settings pane.
      allowLeave = true
      store.getState().goForwardWorktree()
      await Promise.resolve()
      expect(store.getState().worktreeNavHistoryIndex).toBe(2)
      expect(activateView).toHaveBeenCalledWith({ kind: 'settings', sectionId: 'source-control' })
    } finally {
      unregister()
    }
  })
})
