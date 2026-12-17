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

it('replays each uncancelled cold step from the last committed index and retains Forward', async () => {
  useAppStore.setState({
    activeView: 'skills',
    worktreesByRepo: {
      repo: ['repo::/a', 'repo::/b'].map((id) => makeWorktree({ id, repoId: 'repo' }))
    },
    worktreeNavHistory: ['repo::/a', 'repo::/b', 'skills'],
    worktreeNavHistoryIndex: 2
  })
  const { goBackWorktree, goForwardWorktree } = useAppStore.getState()
  const bridge = new AbortController()
  goBackWorktree()
  goBackWorktree()
  goForwardWorktree(bridge.signal)
  bridge.abort()
  expect(useAppStore.getState().worktreeNavHistoryIndex).toBe(2)
  expect(useAppStore.getState().isNavigatingHistory).toBe(false)
  await loadWorktreeActivation()
  expect(useAppStore.getState()).toMatchObject({
    activeWorktreeId: 'repo::/a',
    worktreeNavHistory: ['repo::/a', 'repo::/b', 'skills'],
    worktreeNavHistoryIndex: 0,
    isNavigatingHistory: false
  })
  goForwardWorktree()
  expect(useAppStore.getState().activeWorktreeId).toBe('repo::/b')
  goForwardWorktree()
  expect(useAppStore.getState().activeView).toBe('skills')
})
