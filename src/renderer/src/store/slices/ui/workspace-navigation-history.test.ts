import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { loadWorktreeActivation } from '@/lib/workspace/activation/lazy-worktree-activation'
import { makeWorktree } from '../worktrees/worktree.test-fixture'

afterEach(() => useAppStore.setState(useAppStore.getInitialState(), true))

it('replays page history synchronously before the first workspace activation', () => {
  useAppStore.setState({
    activeView: 'skills',
    worktreeNavHistory: ['automations', 'skills'],
    worktreeNavHistoryIndex: 1
  })
  useAppStore.getState().goBackWorktree()
  expect(useAppStore.getState()).toMatchObject({
    activeView: 'automations',
    worktreeNavHistoryIndex: 0,
    isNavigatingHistory: false
  })
  useAppStore.getState().goForwardWorktree()
  expect(useAppStore.getState().activeView).toBe('skills')
})

it('advances the cursor only when the cold workspace replay succeeds, preserving Forward', async () => {
  useAppStore.setState({
    activeView: 'skills',
    worktreesByRepo: { repo: [makeWorktree({ id: 'repo::/a', repoId: 'repo' })] },
    worktreeNavHistory: ['repo::/a', 'skills'],
    worktreeNavHistoryIndex: 1
  })
  useAppStore.getState().goBackWorktree()
  expect(useAppStore.getState().worktreeNavHistoryIndex).toBe(1)
  expect(useAppStore.getState().isNavigatingHistory).toBe(false)
  await loadWorktreeActivation()
  expect(useAppStore.getState()).toMatchObject({
    activeWorktreeId: 'repo::/a',
    worktreeNavHistory: ['repo::/a', 'skills'],
    worktreeNavHistoryIndex: 0,
    isNavigatingHistory: false
  })
  useAppStore.getState().goForwardWorktree()
  expect(useAppStore.getState().activeView).toBe('skills')
})
