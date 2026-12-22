import { expect, it } from 'vitest'
import { createEditorTabsStore } from '@/store/slices/editor/editor-slice-test-harness'
import { createUpdateWorktreeGitIdentity } from '@/store/slices/worktrees/metadata/worktree-git-identity-update'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { resolveWorktreeGitCopy, worktreeCopyPushTarget } from './worktree-git-copy'

it('reads and updates a detected SSH companion without changing its visible local twin', () => {
  const store = createEditorTabsStore()
  const repo = { id: 'repo', path: '/repo', displayName: 'repo', addedAt: 0, badgeColor: '' }
  const row = makeWorktree({
    id: 'repo::/task',
    repoId: 'repo',
    path: '/task',
    hostId: 'local',
    linkedPR: 9
  })
  store.setState({
    repos: [repo, { ...repo, connectionId: 'remote' }],
    worktreesByRepo: { repo: [row] },
    detectedWorktreesByRepo: {
      repo: {
        repoId: 'repo',
        authoritative: true,
        source: 'git',
        worktrees: [
          {
            ...row,
            head: 'stale',
            branch: 'old',
            linkedPR: 7,
            visible: true,
            ownership: 'external',
            selectedCheckout: false
          },
          {
            ...row,
            hostId: 'ssh:remote',
            visible: false,
            ownership: 'external',
            selectedCheckout: false
          }
        ]
      }
    }
  })
  const copy = resolveWorktreeGitCopy(store.getState(), row.id, 'ssh:remote')
  if (!copy) {
    throw new Error('Expected the SSH copy')
  }
  expect(copy.connectionId).toBe('remote')
  const update = createUpdateWorktreeGitIdentity(store.setState, store.getState)
  update(row.id, { head: 'def456', branch: 'refs/heads/remote' }, copy.hostId)
  expect(store.getState().worktreesByRepo.repo[0]).toBe(row)
  expect(store.getState().detectedWorktreesByRepo.repo.worktrees[1]).toMatchObject({
    head: 'def456',
    branch: 'refs/heads/remote',
    visible: false
  })
  update(row.id, { head: row.head }, 'local')
  expect(store.getState().detectedWorktreesByRepo.repo.worktrees[0]).toMatchObject({
    head: row.head,
    branch: row.branch,
    linkedPR: 9
  })
  expect(store.getState().worktreesByRepo.repo[0]).toBe(row)
  update(row.id, { head: 'abc123', branch: 'refs/heads/local' }, 'local')
  expect(
    store.getState().detectedWorktreesByRepo.repo.worktrees.map((entry) => entry.branch)
  ).toEqual(['refs/heads/local', 'refs/heads/remote'])
})

it('does not apply a late SSH refresh to the remaining unstamped local checkout', () => {
  const store = createEditorTabsStore()
  const row = makeWorktree({
    id: 'repo::/task',
    repoId: 'repo',
    path: '/task',
    hostId: undefined,
    pushTarget: { remoteName: 'origin', branchName: 'local' }
  })
  store.setState({
    repos: [{ id: 'repo', path: '/repo', displayName: 'repo', addedAt: 0, badgeColor: '' }],
    worktreesByRepo: { repo: [row] },
    detectedWorktreesByRepo: {}
  })
  const update = createUpdateWorktreeGitIdentity(store.setState, store.getState)
  update(row.id, { head: 'def456', branch: 'refs/heads/remote' }, 'ssh:remote')
  expect(store.getState().worktreesByRepo.repo[0]).toBe(row)
  expect(worktreeCopyPushTarget(store.getState(), row.id, 'ssh:remote')).toBeUndefined()
})
