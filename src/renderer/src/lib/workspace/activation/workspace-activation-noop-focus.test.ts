import { afterEach, describe, expect, it, vi } from 'vitest'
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

  it('keeps unifiedTabsByWorktree and lastVisitedAtByWorktreeId reference-equal on plain worktree reselect', () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)

    const worktreeId = 'repo-1::/tmp/wt-1'
    const tab = makeTab({ id: 'tab-wt-1', worktreeId, groupId: 'grp-wt-1' })
    useAppStore.setState({
      activeRepoId: 'repo-1',
      activeWorktreeId: worktreeId,
      activeWorkspaceKey: `worktree:${worktreeId}`,
      activeWorkspaceExecutionHostId: null,
      activeView: 'terminal',
      activeTabId: tab.id,
      activeTabType: 'terminal',
      everActivatedWorktreeIds: new Set([worktreeId]),
      worktreesByRepo: { 'repo-1': [makeWorktree({ id: worktreeId, repoId: 'repo-1' })] },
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

    // First plain reselect stamps the unstamped tab once without bumping lastVisitedAtByWorktreeId.
    const visitsBefore = useAppStore.getState().lastVisitedAtByWorktreeId
    activateAndRevealWorktreeWithOutcome(worktreeId, { providesInitialSurface: true })
    const afterStamp = useAppStore.getState()
    expect(afterStamp.lastVisitedAtByWorktreeId).toBe(visitsBefore)
    expect(afterStamp.unifiedTabsByWorktree[worktreeId]?.[0]?.lastFocusedAt).toBe(100_000)

    // Subsequent plain reselect leaves both unifiedTabsByWorktree and lastVisitedAtByWorktreeId unchanged.
    vi.setSystemTime(120_000)
    activateAndRevealWorktreeWithOutcome(worktreeId, { providesInitialSurface: true })
    expect(useAppStore.getState().unifiedTabsByWorktree).toBe(afterStamp.unifiedTabsByWorktree)
    expect(useAppStore.getState().lastVisitedAtByWorktreeId).toBe(
      afterStamp.lastVisitedAtByWorktreeId
    )
  })

  it('keeps unifiedTabsByWorktree and lastVisitedAtByWorktreeId reference-equal on plain folder workspace reselect', () => {
    vi.useFakeTimers()
    vi.setSystemTime(200_000)

    const folderId = 'folder-1'
    const workspaceKey = folderWorkspaceKey(folderId)
    const tab = makeTab({ id: 'tab-folder-1', worktreeId: workspaceKey, groupId: 'grp-folder-1' })
    useAppStore.setState({
      activeRepoId: null,
      activeWorktreeId: workspaceKey,
      activeWorkspaceKey: workspaceKey,
      activeWorkspaceExecutionHostId: null,
      activeView: 'terminal',
      activeTabId: tab.id,
      activeTabType: 'terminal',
      everActivatedWorktreeIds: new Set([workspaceKey]),
      folderWorkspaces: [makeFolderWorkspace({ id: folderId, folderPath: `/tmp/${folderId}` })],
      lastVisitedAtByWorktreeId: { [workspaceKey]: 190_000 },
      tabsByWorktree: {
        [workspaceKey]: [
          {
            id: tab.id,
            ptyId: 'pty-folder-1',
            worktreeId: workspaceKey,
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1_000
          }
        ]
      },
      ptyIdsByTabId: { [tab.id]: ['pty-folder-1'] },
      unifiedTabsByWorktree: { [workspaceKey]: [tab] },
      groupsByWorktree: {
        [workspaceKey]: [
          {
            id: 'grp-folder-1',
            worktreeId: workspaceKey,
            activeTabId: tab.id,
            tabOrder: [tab.id],
            recentTabIds: [tab.id]
          }
        ]
      },
      activeGroupIdByWorktree: { [workspaceKey]: 'grp-folder-1' }
    })

    // First plain reselect stamps the unstamped tab once without bumping lastVisitedAtByWorktreeId.
    const visitsBefore = useAppStore.getState().lastVisitedAtByWorktreeId
    activateAndRevealFolderWorkspaceWithOutcome(folderId, { providesInitialSurface: true })
    const afterStamp = useAppStore.getState()
    expect(afterStamp.lastVisitedAtByWorktreeId).toBe(visitsBefore)
    expect(afterStamp.unifiedTabsByWorktree[workspaceKey]?.[0]?.lastFocusedAt).toBe(200_000)

    // Subsequent plain reselect leaves both unifiedTabsByWorktree and lastVisitedAtByWorktreeId unchanged.
    vi.setSystemTime(220_000)
    activateAndRevealFolderWorkspaceWithOutcome(folderId, { providesInitialSurface: true })
    expect(useAppStore.getState().unifiedTabsByWorktree).toBe(afterStamp.unifiedTabsByWorktree)
    expect(useAppStore.getState().lastVisitedAtByWorktreeId).toBe(
      afterStamp.lastVisitedAtByWorktreeId
    )
  })
})
