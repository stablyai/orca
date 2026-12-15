import { expect, it } from 'vitest'
import type { DetectedWorktreeListResult } from '../../../../../../shared/worktree/types'
import { TEST_REPO } from '../../../repos/repo.test-fixture'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import { makeWorktree } from '../worktree.test-fixture'
import { mergeFetchedWorktrees } from './fetched-worktree-merge'

it('keeps a delayed Git listing from purging workspaces after the drive goes offline', () => {
  const repoId = TEST_REPO.id
  const saved = makeWorktree({
    id: `${repoId}::/repo1/task`,
    repoId,
    path: '/repo1/task',
    hostId: 'local'
  })
  const store = createTestStore()
  seedStore(store, { worktreesByRepo: { [repoId]: [saved] } })
  const publish = (result: DetectedWorktreeListResult) =>
    mergeFetchedWorktrees(store.setState, store.getState, {
      repoId,
      hostId: 'local',
      ownerWasMissingAtStart: false,
      requestStartedWorktrees: [saved],
      refresh: { status: 'admitted', executionHostId: 'local', result }
    })

  expect(
    publish({
      repoId,
      authoritative: false,
      source: 'metadata-fallback',
      worktrees: [],
      catalogVersion: { epoch: 'host', sequence: 2 }
    })
  ).toBe('applied')
  expect(
    publish({
      repoId,
      authoritative: true,
      source: 'git',
      worktrees: [],
      catalogVersion: { epoch: 'host', sequence: 1 }
    })
  ).toBe('superseded')
  expect(selectWorktreesByRepo(store.getState())[repoId]).toEqual([saved])
})
