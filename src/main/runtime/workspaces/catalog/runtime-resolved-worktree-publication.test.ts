import { expect, it } from 'vitest'
import {
  RuntimeResolvedWorktreeCache,
  type ResolvedWorktreeSnapshot
} from './runtime-resolved-worktree-cache'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'

it('keeps a newer inventory published when an older scan completes last', async () => {
  const git = {
    path: '/work/new',
    head: 'abc123',
    branch: 'main',
    isBare: false,
    isMainWorktree: true
  }
  const worktree: ResolvedWorktree = {
    ...git,
    id: 'new::/work/new',
    repoId: 'new',
    hostId: 'local',
    displayName: 'New workspace',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null,
    git
  }
  const oldSnapshot: ResolvedWorktreeSnapshot = { worktrees: [], platformByRepoId: new Map() }
  const latest: ResolvedWorktreeSnapshot = {
    worktrees: [worktree],
    platformByRepoId: new Map([['new', 'linux']])
  }
  const cache = new RuntimeResolvedWorktreeCache()
  const older = Promise.withResolvers<ResolvedWorktreeSnapshot>()
  const newer = Promise.withResolvers<ResolvedWorktreeSnapshot>()
  const oldRead = cache.getSnapshot(() => older.promise, 60_000, 1)
  const newRead = cache.getSnapshot(() => newer.promise, 60_000, 2)
  newer.resolve(latest)
  await newRead
  older.resolve(oldSnapshot)
  await expect(oldRead).resolves.toEqual(oldSnapshot)

  expect(cache.lookup('local', worktree.id)?.displayName).toBe('New workspace')
  expect(cache.peek()?.inventoryRevision).toBe(2)
  await expect(
    cache.getSnapshot(
      async () => {
        throw new Error('Fresh inventory should not be recomputed')
      },
      60_000,
      2
    )
  ).resolves.toMatchObject(latest)
})
