import { expect, it } from 'vitest'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import { createRemoveWorktree } from './remove-worktree'

it('keeps a stale force-delete option out of the next queued attempt', async () => {
  const store = createTestStore()
  const id = 'repo::/tmp/wt'
  const row = makeWorktree({ id, repoId: 'repo', hostId: 'local' })
  seedStore(store, {
    repos: [{ id: 'repo', path: '/tmp/repo', displayName: 'repo', badgeColor: '', addedAt: 0 }],
    worktreesByRepo: { repo: [row] }
  })
  const remove = createRemoveWorktree(store.setState, store.getState, async () => {
    throw new Error('Worktree has uncommitted or untracked changes.')
  })
  const prior = remove({ id, executionHostId: 'local' })
  store.getState().clearWorktreeDeleteState(id, 'local')
  store.getState().markWorktreesQueuedForDeletion([{ id, hostId: 'local' }])
  expect(await prior).toMatchObject({ ok: false, superseded: true })
  expect(store.getState().deleteStateByWorktreeId[`local|${id}`]).toMatchObject({
    phase: 'queued',
    isDeleting: true,
    canForceDelete: false
  })
})
