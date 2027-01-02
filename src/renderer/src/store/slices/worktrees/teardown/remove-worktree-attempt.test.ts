import { expect, it } from 'vitest'
import { toWorktreeRemovalTarget } from '@/lib/workspace/ownership/worktree-operation-route'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import { beginHostQualifiedRemoval } from './host-qualified-worktree-removal'
import { dropConfirmedHostRow } from './host-qualified-worktree-row-removal'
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
  const prior = remove({ id, executionHostId: 'local', checkoutId: null })
  store.getState().clearWorktreeDeleteState(id, 'local')
  store.getState().markWorktreesQueuedForDeletion([{ id, hostId: 'local' }])
  expect(await prior).toMatchObject({ ok: false, superseded: true })
  expect(store.getState().deleteStateByWorktreeId[`local|${id}`]).toMatchObject({
    phase: 'queued',
    isDeleting: true,
    canForceDelete: false
  })
})

it('keeps an unstamped local checkout distinct from the focused server copy during removal', () => {
  const store = createTestStore()
  const local = makeWorktree({ id: 'repo1::/topic', repoId: TEST_REPO.id })
  seedStore(store, {
    repos: [TEST_REPO, { ...TEST_REPO, executionHostId: 'runtime:box' }],
    worktreesByRepo: { [TEST_REPO.id]: [local] },
    activeWorktreeId: local.id,
    activeWorkspaceExecutionHostId: 'runtime:box'
  })

  const target = toWorktreeRemovalTarget(store.getState(), local)
  expect(
    beginHostQualifiedRemoval(store.getState, target.id, target.executionHostId, false)
  ).toMatchObject({
    ok: true,
    hostId: 'local',
    sameIdSurvivingHostId: 'runtime:box'
  })
  const paired = makeWorktree({ ...local, hostId: 'runtime:box', runtimeOwnerEnvironmentId: 'box' })
  store.setState({ worktreesByRepo: { [TEST_REPO.id]: [local, paired] } })
  const kept = dropConfirmedHostRow(store.setState, local.id, 'runtime:box', null, false, {
    key: local.id,
    via: 'box'
  })
  expect(kept).toBe(true)
  expect(store.getState().worktreesByRepo[TEST_REPO.id]).toEqual([local])
  expect(store.getState().activeWorkspaceExecutionHostId).toBe('local')
})
