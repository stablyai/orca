// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { worktreeWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { createTestStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'

it('makes the repo of a workspace opened without a transition active', () => {
  const wtA = makeWorktree({ id: 'repo-a::/repo-a/feat', repoId: 'repo-a', path: '/repo-a/feat' })
  const wtB = makeWorktree({ id: 'repo-b::/repo-b/feat', repoId: 'repo-b', path: '/repo-b/feat' })
  const store = createTestStore()
  store.setState({
    worktreesByRepo: { 'repo-a': [wtA], 'repo-b': [wtB] },
    activeRepoId: 'repo-a',
    activeWorktreeId: wtA.id,
    activeWorkspaceKey: worktreeWorkspaceKey(wtA.id)
  })

  // As "Seen in", surface reveals and host reselects do: id (and host) only.
  store.getState().setActiveWorktree(wtB.id)

  expect(store.getState().activeWorktreeId).toBe(wtB.id)
  expect(store.getState().activeRepoId).toBe('repo-b')
})

it('keeps a repo made active after the workspace when the open workspace is reselected', () => {
  const wtA = makeWorktree({ id: 'repo-a::/repo-a/feat', repoId: 'repo-a', path: '/repo-a/feat' })
  const store = createTestStore()
  store.setState({
    worktreesByRepo: { 'repo-a': [wtA] },
    activeRepoId: 'repo-c',
    activeWorktreeId: wtA.id,
    activeWorkspaceKey: worktreeWorkspaceKey(wtA.id)
  })

  // As a terminal link or agent reveal in the open workspace does after Add repo, then Skip.
  store.getState().setActiveWorktree(wtA.id)

  expect(store.getState().activeRepoId).toBe('repo-c')
})
