// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { prepareFolderReveal } from './window-ownership-tab-reveal'

it('supersedes only the Explorer request queued by the previous folder activation', () => {
  const initial = useAppStore.getState()
  const target = { worktreeId: 'repo::/project', executionHostId: 'runtime:paired' } as const
  const row = makeWorktree({
    id: target.worktreeId,
    repoId: 'repo',
    hostId: target.executionHostId,
    path: '/project'
  })
  const pending = () => useAppStore.getState().pendingExplorerReveal
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
  try {
    useAppStore.setState({
      activeWorktreeId: target.worktreeId,
      activeWorkspaceExecutionHostId: target.executionHostId,
      worktreesByRepo: { repo: [row] }
    })
    const older = prepareFolderReveal({ ...target, revealFolderPath: '/project/old' })
    older.reveal?.()
    expect(pending()?.filePath).toBe('/project/old')
    prepareFolderReveal({ worktreeId: 'other' })
    expect(pending()).toBeNull()

    const newest = prepareFolderReveal({ ...target, revealFolderPath: '/project/new' })
    newest.reveal?.()
    older.reveal?.()
    const routed = pending()
    expect(routed?.filePath).toBe('/project/new')

    useAppStore.getState().revealInExplorer(target.worktreeId, '/project/new')
    const unrelated = pending()
    expect(unrelated).toEqual(routed)
    expect(unrelated).not.toBe(routed)
    prepareFolderReveal({ worktreeId: 'other' })
    expect(pending()).toBe(unrelated)
  } finally {
    clock.mockRestore()
    useAppStore.setState(initial, true)
  }
})
