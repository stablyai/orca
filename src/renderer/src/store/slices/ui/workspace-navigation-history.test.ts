// @vitest-environment happy-dom
import { StrictMode, createElement, type ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '../../types'
import { useAppStore } from '../../index'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { makeFolderWorkspace } from '../../folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '../worktrees/worktree.test-fixture'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  recordWorkspaceTabSwitch,
  subscribeWorkspaceTabHistory
} from '../../../app-shell/WorkspaceTabHistoryGate'
import { registerSettingsLeaveGuard } from '../../../components/settings/page/settings-leave-guard'
import { applyWorktreeNavViewEntry } from '../../../lib/workspace/activation/worktree-nav-view-history-replay'
import { useSettingsHistory } from '../../../components/settings/page/use-settings-history'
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
const DEAD = 'folder:deleted'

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

  it('closes a replayed Settings with the cursor on the view it left', () => {
    const prev = useAppStore.getState()
    const pane: WorktreeNavHistoryEntry = { kind: 'settings', sectionId: 'general' }
    try {
      setWorktreeNavViewActivator(applyWorktreeNavViewEntry)
      useAppStore.setState({
        activeView: 'tasks',
        worktreeNavHistory: [WT, pane, DEAD, 'tasks', 'skills'],
        worktreeNavHistoryIndex: 3
      })
      useAppStore.getState().goBackWorktree()
      useAppStore.getState().closeSettingsPage()
      expect(useAppStore.getState().activeView).toBe('tasks')
      expect(useAppStore.getState().worktreeNavHistory).toEqual([WT, pane, DEAD, 'tasks', 'skills'])
      expect(useAppStore.getState().worktreeNavHistoryIndex).toBe(3)

      // A tab closed between Settings and the view it left must not cost the Forward history.
      const tab = (tabId: string): WorktreeNavHistoryEntry => ({
        kind: 'workspace-tab',
        worktreeId: WT,
        tabId
      })
      const steps = [pane, tab('B'), tab('C'), 'skills']
      useAppStore.setState({
        activeView: 'terminal',
        activeWorktreeId: WT,
        worktreesByRepo: { [REPO]: [makeWorktree({ id: WT, repoId: REPO })] },
        unifiedTabsByWorktree: { [WT]: [makeTab(WT, 'C')] },
        worktreeNavHistory: steps,
        worktreeNavHistoryIndex: 2
      })
      useAppStore.getState().goBackWorktree()
      useAppStore.getState().closeSettingsPage()
      expect(useAppStore.getState().worktreeNavHistory).toEqual(steps)
      expect(useAppStore.getState().worktreeNavHistoryIndex).toBe(2)

      // The mirror: Forward into Settings over the closed tab.
      const mirrored = [tab('C'), tab('B'), pane]
      useAppStore.setState({
        activeView: 'terminal',
        worktreeNavHistory: mirrored,
        worktreeNavHistoryIndex: 0
      })
      useAppStore.getState().goForwardWorktree()
      useAppStore.getState().closeSettingsPage()
      expect(useAppStore.getState().worktreeNavHistory).toEqual(mirrored)
      expect(useAppStore.getState().worktreeNavHistoryIndex).toBe(0)

      // Opening Settings directly still closes back onto the entry behind it.
      useAppStore.setState({
        activeView: 'skills',
        worktreeNavHistory: ['skills'],
        worktreeNavHistoryIndex: 0
      })
      useAppStore.getState().openSettingsPage()
      useAppStore.getState().recordViewVisit(pane)
      useAppStore.getState().closeSettingsPage()
      expect(useAppStore.getState().worktreeNavHistory).toEqual(['skills', pane])
      expect(useAppStore.getState().worktreeNavHistoryIndex).toBe(0)

      // The history cap can evict the origin during a long visit.
      useAppStore.getState().openSettingsPage()
      useAppStore.setState({ worktreeNavHistory: [pane], worktreeNavHistoryIndex: 0 })
      useAppStore.getState().closeSettingsPage()
      expect(useAppStore.getState().worktreeNavHistory).toEqual([pane, 'skills'])
      expect(useAppStore.getState().worktreeNavHistoryIndex).toBe(1)
    } finally {
      useAppStore.setState(prev, true)
    }
  })

  it('records tab switches across regular git worktrees and folder workspaces while ignoring closes, replay, and workspace switches', () => {
    const { store } = historyStore([OTHER, WT])
    const termTab = makeTab(WT, 'term-1', 'terminal')
    const browserTab = makeTab(WT, 'browser-1', 'browser')
    const otherTab = makeTab(OTHER, 'other-1', 'terminal')
    store.setState({ activeWorktreeId: WT, activeView: 'terminal' })
    setWorkspaceTabs(store, WT, [termTab, browserTab], 'term-1')
    setWorkspaceTabs(store, OTHER, [otherTab], 'other-1')

    const unsubscribe = subscribeWorkspaceTabHistory(store)
    try {
      // Switching from terminal tab to browser tab in a regular git worktree records both.
      setWorkspaceTabs(store, WT, [termTab, browserTab], 'browser-1')
      // Reopening the workspace already shown at a tab is not another step.
      store.getState().recordWorktreeVisit(WT)
      expect(store.getState().worktreeNavHistory).toEqual([
        OTHER,
        { kind: 'workspace-tab', worktreeId: WT, tabId: 'term-1' },
        { kind: 'workspace-tab', worktreeId: WT, tabId: 'browser-1' }
      ])

      // Replay does not append.
      store.setState({ isNavigatingHistory: true })
      setWorkspaceTabs(store, WT, [termTab, browserTab], 'term-1')
      store.setState({ isNavigatingHistory: false })

      // Closing the active tab moves to the remaining tab without recording a step.
      setWorkspaceTabs(store, WT, [browserTab], 'browser-1')

      // Switching to a different workspace does not record a workspace-tab switch.
      store.setState({ activeWorktreeId: OTHER })
      expect(store.getState().worktreeNavHistory).toEqual([
        OTHER,
        { kind: 'workspace-tab', worktreeId: WT, tabId: 'term-1' },
        { kind: 'workspace-tab', worktreeId: WT, tabId: 'browser-1' }
      ])
    } finally {
      unsubscribe()
    }
  })

  it('keeps the tab left as a step when an unrecorded close moved the cursor off it', () => {
    const tab = (tabId: string): WorktreeNavHistoryEntry => ({
      kind: 'workspace-tab',
      worktreeId: WT,
      tabId
    })
    // Back to B, close B (selects C unrecorded), then switch C -> D.
    const { store } = historyStore([tab('A'), tab('B'), tab('C')])
    store.setState({ worktreeNavHistoryIndex: 1 })
    recordWorkspaceTabSwitch(store, WT, 'C', 'D')
    expect(store.getState().worktreeNavHistory).toEqual([tab('A'), tab('B'), tab('C'), tab('D')])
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
    expect(store.getState().activeTabId).toBe('tab-1')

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

  it('skips the dead initial pane of a deep link under StrictMode and keeps forward history through rapid async replay', async () => {
    const prev = useAppStore.getState()
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(StrictMode, null, children)
    try {
      // Deep-linking to a non-general pane under StrictMode skips dead 'general' and records the target pane.
      useAppStore.setState({
        activeView: 'settings',
        settingsNavigationTarget: { pane: 'appearance', repoId: null },
        settingsHistorySectionRequest: null,
        worktreeNavHistory: [WT],
        worktreeNavHistoryIndex: 0
      })
      const nonGeneralLink = renderHook(
        ({ sectionId }: { sectionId: string }) =>
          useSettingsHistory(sectionId, async () => true, []),
        { initialProps: { sectionId: 'general' }, wrapper }
      )
      expect(useAppStore.getState().worktreeNavHistory).toEqual([WT])
      nonGeneralLink.rerender({ sectionId: 'appearance' })
      expect(useAppStore.getState().worktreeNavHistory).toEqual([
        WT,
        { kind: 'settings', sectionId: 'appearance' }
      ])
      nonGeneralLink.unmount()

      // Rapid Back/replay while selectSection is async does not truncate forward history.
      useAppStore.setState({
        activeView: 'settings',
        settingsNavigationTarget: null,
        settingsHistorySectionRequest: null,
        worktreeNavHistory: [
          { kind: 'settings', sectionId: 'general' },
          { kind: 'settings', sectionId: 'appearance' },
          { kind: 'settings', sectionId: 'shortcuts' }
        ],
        worktreeNavHistoryIndex: 2
      })
      const pendingSelects: { sectionId: string; resolve: () => void }[] = []
      const selectSection = vi.fn(
        (sectionId: string) =>
          new Promise<boolean>((resolve) => {
            pendingSelects.push({ sectionId, resolve: () => resolve(true) })
          })
      )
      const replay = renderHook(
        ({ sectionId }: { sectionId: string }) => useSettingsHistory(sectionId, selectSection, []),
        { initialProps: { sectionId: 'shortcuts' } }
      )

      // First Back requests 'appearance', then a rapid second Back requests 'general' before it settles.
      act(() => {
        useAppStore.setState({
          worktreeNavHistoryIndex: 1,
          settingsHistorySectionRequest: 'appearance'
        })
      })
      act(() => {
        useAppStore.setState({
          worktreeNavHistoryIndex: 0,
          settingsHistorySectionRequest: 'general'
        })
      })
      expect(pendingSelects.map((item) => item.sectionId)).toEqual(['appearance', 'general'])

      // Stale 'appearance' resolves first, then 'general' settles — neither truncates 'shortcuts'.
      pendingSelects[0]?.resolve()
      replay.rerender({ sectionId: 'appearance' })
      pendingSelects[1]?.resolve()
      replay.rerender({ sectionId: 'general' })
      expect(useAppStore.getState().worktreeNavHistory).toEqual([
        { kind: 'settings', sectionId: 'general' },
        { kind: 'settings', sectionId: 'appearance' },
        { kind: 'settings', sectionId: 'shortcuts' }
      ])
      expect(useAppStore.getState().worktreeNavHistoryIndex).toBe(0)

      // Subsequent manual pane switch records normally again.
      replay.rerender({ sectionId: 'terminal' })
      expect(useAppStore.getState().worktreeNavHistory).toEqual([
        { kind: 'settings', sectionId: 'general' },
        { kind: 'settings', sectionId: 'terminal' }
      ])
      replay.unmount()
    } finally {
      useAppStore.setState(prev, true)
    }
  })

  it('keeps recording Settings panes after a replay that leaves the pane unchanged', async () => {
    const prev = useAppStore.getState()
    const pane = (sectionId: string): WorktreeNavHistoryEntry => ({ kind: 'settings', sectionId })
    const replayTo = async (index: number, sectionId: string): Promise<void> => {
      await act(async () => {
        useAppStore.setState({
          worktreeNavHistoryIndex: index,
          settingsHistorySectionRequest: sectionId
        })
      })
    }
    try {
      useAppStore.setState({
        activeView: 'settings',
        settingsNavigationTarget: null,
        settingsHistorySectionRequest: null,
        worktreeNavHistory: [pane('general'), pane('appearance'), pane('shortcuts')],
        worktreeNavHistoryIndex: 2
      })
      // 'appearance' hangs on a discard prompt; the pane refuses 'general'.
      const selectSection = vi.fn((sectionId: string) =>
        sectionId === 'appearance'
          ? new Promise<boolean>(() => {})
          : Promise.resolve(sectionId !== 'general')
      )
      const view = renderHook(
        ({ sectionId }: { sectionId: string }) => useSettingsHistory(sectionId, selectSection, []),
        { initialProps: { sectionId: 'shortcuts' } }
      )

      await replayTo(1, 'appearance')
      await replayTo(2, 'shortcuts')
      view.rerender({ sectionId: 'terminal' })
      expect(useAppStore.getState().worktreeNavHistory).toEqual([
        pane('general'),
        pane('appearance'),
        pane('shortcuts'),
        pane('terminal')
      ])

      await replayTo(0, 'general')
      view.rerender({ sectionId: 'appearance' })
      expect(useAppStore.getState().worktreeNavHistory).toEqual([
        pane('general'),
        pane('appearance')
      ])
      view.unmount()

      // A replayed pane that no longer exists falls back without truncating forward history.
      useAppStore.setState({
        worktreeNavHistory: [pane('repo-x'), pane('general'), pane('appearance')],
        worktreeNavHistoryIndex: 2
      })
      const sections = [{ id: 'general' }, { id: 'appearance' }]
      const removed = renderHook(
        ({ sectionId }: { sectionId: string }) =>
          useSettingsHistory(sectionId, async () => true, sections),
        { initialProps: { sectionId: 'appearance' } }
      )
      await replayTo(0, 'repo-x')
      removed.rerender({ sectionId: 'repo-x' })
      removed.rerender({ sectionId: 'general' })
      expect(useAppStore.getState().worktreeNavHistory).toEqual([
        pane('repo-x'),
        pane('general'),
        pane('appearance')
      ])
      removed.unmount()
    } finally {
      useAppStore.setState(prev, true)
    }
  })
})
