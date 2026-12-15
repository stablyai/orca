import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerPendingCreatedTab } from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { showFramePatch } from '@/store/slices/tabs/moved-tab-selection'
import {
  peekPendingFrameDrawnFollow,
  recordPendingFrameDrawnFollow,
  workspaceFollowSelectionKey
} from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-follow-intent'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  activateAndRevealFolderWorkspaceWithOutcome,
  activateAndRevealWorktreeWithOutcome
} from './worktree-activation'

function makeTab(overrides: Partial<Tab> & Pick<Tab, 'id' | 'worktreeId' | 'groupId'>): Tab {
  return {
    contentType: 'terminal',
    entityId: overrides.id,
    label: overrides.id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1_000,
    isPinned: false,
    isPreview: false,
    ...overrides
  }
}

describe('no-op reselect focus and visit suppression', () => {
  const initialSnapshot = useAppStore.getState()

  afterEach(() => {
    vi.useRealTimers()
    useAppStore.setState(initialSnapshot, true)
  })

  it('makes plain re-activation of the already-focused tab a no-op while preserving A -> B -> A and preview promotion', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)

    const store = createTestStore()
    const tabA1 = makeTab({ id: 'tab-a1', worktreeId: 'wt-a', groupId: 'grp-a' })
    const tabA2 = makeTab({
      id: 'tab-a2',
      worktreeId: 'wt-a',
      groupId: 'grp-a',
      isPreview: true,
      lastFocusedAt: 9_000
    })
    const tabB1 = makeTab({ id: 'tab-b1', worktreeId: 'wt-b', groupId: 'grp-b' })
    store.setState({
      activeWorktreeId: 'wt-a',
      unifiedTabsByWorktree: { 'wt-a': [tabA1, tabA2], 'wt-b': [tabB1] },
      groupsByWorktree: {
        'wt-a': [
          {
            id: 'grp-a',
            worktreeId: 'wt-a',
            activeTabId: 'tab-a1',
            tabOrder: ['tab-a1', 'tab-a2'],
            recentTabIds: ['tab-a1']
          }
        ],
        'wt-b': [
          {
            id: 'grp-b',
            worktreeId: 'wt-b',
            activeTabId: 'tab-b1',
            tabOrder: ['tab-b1'],
            recentTabIds: ['tab-b1']
          }
        ]
      },
      activeGroupIdByWorktree: { 'wt-a': 'grp-a', 'wt-b': 'grp-b' }
    })

    // Unstamped tab gets stamped once on first activation.
    store.getState().activateTab('tab-a1', { worktreeId: 'wt-a', preservePreview: true })
    const afterFirst = store.getState()
    expect(afterFirst.unifiedTabsByWorktree['wt-a']?.[0]?.lastFocusedAt).toBe(10_000)

    // Plain re-activation of the same already-active tab is a reference-equal no-op.
    vi.setSystemTime(20_000)
    store.getState().activateTab('tab-a1', { worktreeId: 'wt-a', preservePreview: true })
    expect(store.getState()).toBe(afterFirst)
    expect(store.getState().unifiedTabsByWorktree).toBe(afterFirst.unifiedTabsByWorktree)

    // Switching A -> B -> A stamps B1 and then stamps A1 again.
    vi.setSystemTime(30_000)
    store.setState({ activeWorktreeId: 'wt-b' })
    store.getState().activateTab('tab-b1', { worktreeId: 'wt-b', preservePreview: true })
    expect(store.getState().unifiedTabsByWorktree['wt-b']?.[0]?.lastFocusedAt).toBe(30_000)

    vi.setSystemTime(40_000)
    store.setState({ activeWorktreeId: 'wt-a' })
    store.getState().activateTab('tab-a1', { worktreeId: 'wt-a', preservePreview: true })
    expect(store.getState().unifiedTabsByWorktree['wt-a']?.[0]?.lastFocusedAt).toBe(40_000)

    // Preview promotion without preservePreview still mutates even on an already-active tab.
    store.setState((s) => ({
      groupsByWorktree: {
        ...s.groupsByWorktree,
        'wt-a': [
          { ...s.groupsByWorktree['wt-a']![0]!, activeTabId: 'tab-a2', recentTabIds: ['tab-a2'] }
        ]
      }
    }))
    store.getState().activateTab('tab-a2', { worktreeId: 'wt-a', preservePreview: true })
    const beforePromote = store.getState()
    vi.setSystemTime(50_000)
    store.getState().activateTab('tab-a2', { worktreeId: 'wt-a' })
    expect(store.getState().unifiedTabsByWorktree).not.toBe(beforePromote.unifiedTabsByWorktree)
    expect(store.getState().unifiedTabsByWorktree['wt-a']?.[1]?.lastFocusedAt).toBe(50_000)
  })

  function seedWorkspace(folder: boolean, lastFocusedAt?: number) {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    const folderId = 'folder-1'
    const worktreeId = folder ? folderWorkspaceKey(folderId) : 'repo-1::/tmp/wt-1'
    const tab = makeTab({ id: 'tab-wt-1', worktreeId, groupId: 'grp-wt-1', lastFocusedAt })
    useAppStore.setState({
      activeRepoId: folder ? null : 'repo-1',
      activeWorktreeId: worktreeId,
      activeWorkspaceKey: folder ? folderWorkspaceKey(folderId) : `worktree:${worktreeId}`,
      folderWorkspaces: folder
        ? [makeFolderWorkspace({ id: folderId, folderPath: '/tmp/folder-1' })]
        : [],
      activeWorkspaceExecutionHostId: null,
      activeView: 'terminal',
      activeTabId: tab.id,
      activeTabType: 'terminal',
      everActivatedWorktreeIds: new Set([worktreeId]),
      worktreesByRepo: {
        'repo-1': [
          ...(folder ? [] : [makeWorktree({ id: worktreeId, repoId: 'repo-1' })]),
          makeWorktree({ id: 'repo-1::/tmp/empty', repoId: 'repo-1' })
        ]
      },
      lastVisitedAtByWorktreeId: { [worktreeId]: 90_000 },
      tabsByWorktree: {
        [worktreeId]: [
          {
            id: tab.id,
            ptyId: 'pty-wt-1',
            worktreeId,
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1_000
          }
        ]
      },
      ptyIdsByTabId: { [tab.id]: ['pty-wt-1'] },
      unifiedTabsByWorktree: { [worktreeId]: [tab] },
      groupsByWorktree: {
        [worktreeId]: [
          {
            id: 'grp-wt-1',
            worktreeId,
            activeTabId: tab.id,
            tabOrder: [tab.id],
            recentTabIds: [tab.id]
          }
        ]
      },
      activeGroupIdByWorktree: { [worktreeId]: 'grp-wt-1' }
    })

    const activate = () =>
      folder
        ? activateAndRevealFolderWorkspaceWithOutcome(folderId, { providesInitialSurface: true })
        : activateAndRevealWorktreeWithOutcome(worktreeId, { providesInitialSurface: true })
    return { tab, worktreeId, activate }
  }

  it('records a return through another split even when the header focuses the group first', () => {
    const { worktreeId, tab } = seedWorkspace(false)
    const other = makeTab({ id: 'other', groupId: 'split', worktreeId })
    const state = useAppStore.getState()
    useAppStore.setState({
      unifiedTabsByWorktree: { [worktreeId]: [tab, other] },
      groupsByWorktree: {
        [worktreeId]: [
          ...state.groupsByWorktree[worktreeId]!,
          { id: other.groupId, worktreeId, activeTabId: other.id, tabOrder: [other.id] }
        ]
      }
    })
    state.activateTab(tab.id, { worktreeId, recordFocus: true })
    state.focusGroup(worktreeId, other.groupId)
    expect(state.getActiveTab(worktreeId)?.id).toBe(other.id)
    vi.setSystemTime(120_000)
    state.focusGroup(worktreeId, tab.groupId)
    state.activateTab(tab.id)
    expect(state.getActiveTab(worktreeId)?.lastFocusedAt).toBe(120_000)
    vi.setSystemTime(130_000)
    state.focusGroup(worktreeId, tab.groupId)
    state.activateTab(tab.id)
    expect(state.getActiveTab(worktreeId)?.lastFocusedAt).toBe(120_000)
  })

  it('keeps the recorded focus when a mirrored tab drops its false preview flag', () => {
    const { worktreeId, tab } = seedWorkspace(true)
    useAppStore.setState({
      activeWorkspaceExecutionHostId: 'runtime:remote',
      folderWorkspaces: [makeFolderWorkspace({ id: 'folder-1', executionHostId: 'runtime:remote' })]
    })
    const state = useAppStore.getState()
    state.activateTab(tab.id, { worktreeId, preservePreview: true, recordFocus: true })
    expect(state.getActiveTab(worktreeId)?.isPreview).toBe(false)
    vi.setSystemTime(120_000)
    state.activateTab(tab.id)
    expect(state.getActiveTab(worktreeId)).not.toHaveProperty('isPreview')
    expect(state.getActiveTab(worktreeId)?.lastFocusedAt).toBe(100_000)
    vi.setSystemTime(130_000)
    state.activateTab(tab.id)
    expect(state.getActiveTab(worktreeId)?.lastFocusedAt).toBe(100_000)
  })

  describe.each(['folder', 'worktree'])('%s', (kind) => {
    it('stamps an unstamped tab once and records a return through an empty workspace', () => {
      const { worktreeId, activate } = seedWorkspace(kind === 'folder')
      const visits = useAppStore.getState().lastVisitedAtByWorktreeId
      activate()
      const stamped = useAppStore.getState().unifiedTabsByWorktree
      expect(stamped[worktreeId]?.[0]?.lastFocusedAt).toBe(100_000)
      vi.setSystemTime(120_000)
      activate()
      expect(useAppStore.getState().unifiedTabsByWorktree).toBe(stamped)
      expect(useAppStore.getState().lastVisitedAtByWorktreeId).toBe(visits)
      const empty = 'repo-1::/tmp/empty'
      activateAndRevealWorktreeWithOutcome(empty, { providesInitialSurface: true })
      expect(useAppStore.getState().activeWorktreeId).toBe(empty)
      expect(useAppStore.getState().getActiveTab(empty)).toBeNull()
      vi.setSystemTime(150_000)
      activate()
      expect(useAppStore.getState().unifiedTabsByWorktree[worktreeId]?.[0]?.lastFocusedAt).toBe(
        150_000
      )
    })

    it('reselects a hydrated tab without restamping or letting an earlier create frame steal focus', () => {
      const { worktreeId, tab, activate } = seedWorkspace(kind === 'folder', 42)
      const before = useAppStore.getState()
      const created = makeTab({ id: 'pending', groupId: tab.groupId, worktreeId })
      const reply = registerPendingCreatedTab(worktreeId, created.id)
      try {
        before.activateTab(created.id, { worktreeId })
        recordPendingFrameDrawnFollow({
          worktreeId,
          environmentId: 'remote',
          target: { kind: 'terminal', desktopTabId: created.id },
          selection: workspaceFollowSelectionKey(before, worktreeId),
          recordedAt: Date.now()
        })
        activate()
        const after = useAppStore.getState()
        expect(after.unifiedTabsByWorktree).toBe(before.unifiedTabsByWorktree)
        expect(after.lastVisitedAtByWorktreeId).toBe(before.lastVisitedAtByWorktreeId)
        const group = after.groupsByWorktree[worktreeId]![0]!
        showFramePatch(useAppStore, {
          unifiedTabsByWorktree: { [worktreeId]: [tab, created] },
          groupsByWorktree: { [worktreeId]: [{ ...group, tabOrder: [tab.id, created.id] }] }
        })
        expect(useAppStore.getState().getActiveTab(worktreeId)?.id).toBe(tab.id)
        expect(peekPendingFrameDrawnFollow(worktreeId)).toBeNull()
      } finally {
        reply('main', true)
      }
    })
  })
})
