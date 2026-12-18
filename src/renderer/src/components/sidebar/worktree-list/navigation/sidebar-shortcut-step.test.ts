import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { loadWorktreeActivation } from '@/lib/workspace/activation/lazy-worktree-activation'
import { stepSidebarWorkspace } from './sidebar-shortcut-step'

it('two separate steps advance through both rows before activation has loaded', async () => {
  const worktrees = ['repo::/a', 'repo::/b', 'repo::/c'].map((id) =>
    makeWorktree({ id, repoId: 'repo', hostId: 'local' })
  )
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: 'repo::/a',
    activeWorkspaceExecutionHostId: 'local',
    worktreesByRepo: { repo: worktrees },
    worktreeNavHistory: ['repo::/a'],
    worktreeNavHistoryIndex: 0
  })
  const rows = worktrees.map((worktree) => ({
    type: 'item' as const,
    rowKey: worktree.id,
    sectionKey: 'repo',
    worktree,
    repo: undefined,
    depth: 0,
    groupDepth: 0,
    isLastLineageChild: false,
    lineageChildCount: 0
  }))
  const next = (): void => {
    const state = useAppStore.getState()
    stepSidebarWorkspace({
      rows,
      pinnedDisplayPolicy: 'single-location',
      activeWorktreeId: state.activeWorktreeId,
      activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId,
      lastActiveWorkspace: null,
      navHistory: state.worktreeNavHistory,
      navHistoryIndex: state.worktreeNavHistoryIndex,
      direction: 'down',
      withBots: false
    })?.activate()
  }
  try {
    next()
    next()
    expect(useAppStore.getState().activeWorktreeId).toBe('repo::/a')
    await loadWorktreeActivation()
    expect(useAppStore.getState().worktreeNavHistory).toEqual([
      'repo::/a',
      'local|repo::/b',
      'local|repo::/c'
    ])
    expect(useAppStore.getState().activeWorktreeId).toBe('repo::/c')
  } finally {
    useAppStore.setState(useAppStore.getInitialState(), true)
  }
})
