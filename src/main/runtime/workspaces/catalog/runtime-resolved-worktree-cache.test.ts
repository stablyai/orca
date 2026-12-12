import { describe, expect, it } from 'vitest'
import {
  RuntimeResolvedWorktreeCache,
  type ResolvedWorktreeSnapshot
} from './runtime-resolved-worktree-cache'
import { resolvedWorktreeRow } from './resolved-worktree-row'

function snapshotWith(repoId: string): ResolvedWorktreeSnapshot {
  const worktree = resolvedWorktreeRow(`${repoId}::/work/${repoId}`, 'local', null, undefined)
  return { worktrees: worktree ? [worktree] : [], platformByRepoId: new Map() }
}

describe('RuntimeResolvedWorktreeCache', () => {
  it('keeps the newer inventory when an older scan finishes last', async () => {
    const cache = new RuntimeResolvedWorktreeCache()
    const older = Promise.withResolvers<ResolvedWorktreeSnapshot>()
    const newer = Promise.withResolvers<ResolvedWorktreeSnapshot>()
    const olderRead = cache.getSnapshot(() => older.promise, 60_000, 1)
    // Hiding a project (store.updateRepo) advances the inventory revision without invalidating the cache.
    const newerRead = cache.getSnapshot(() => newer.promise, 60_000, 2)

    newer.resolve(snapshotWith('newer'))
    await newerRead
    older.resolve(snapshotWith('older'))
    await expect(olderRead).resolves.toEqual(snapshotWith('older'))

    expect(cache.peek()?.inventoryRevision).toBe(2)
    expect(cache.lookup('local', 'newer::/work/newer')?.displayName).toBe('newer')
    expect(cache.isFresh(2)).toBe(true)
  })

  it('publishes an older scan that finishes while a newer one is still running', async () => {
    const cache = new RuntimeResolvedWorktreeCache()
    const older = Promise.withResolvers<ResolvedWorktreeSnapshot>()
    const newer = Promise.withResolvers<ResolvedWorktreeSnapshot>()
    const olderRead = cache.getSnapshot(() => older.promise, 60_000, 1)
    const newerRead = cache.getSnapshot(() => newer.promise, 60_000, 2)

    older.resolve(snapshotWith('older'))
    await olderRead
    expect(cache.peek()?.inventoryRevision).toBe(1)

    newer.resolve(snapshotWith('newer'))
    await newerRead
    expect(cache.peek()?.inventoryRevision).toBe(2)
  })
})

describe('RuntimeResolvedWorktreeCache.peekLastKnown', () => {
  it('keeps the last resolved listing after an invalidation', async () => {
    const cache = new RuntimeResolvedWorktreeCache()
    await cache.getSnapshot(async () => snapshotWith('app'), 60_000, 0)

    cache.invalidateResolved()

    expect(cache.peek()).toBeNull()
    expect(cache.peekLastKnown()?.worktrees.map((item) => item.id)).toEqual(['app::/work/app'])
  })

  it('moves to the newest resolved listing', async () => {
    const cache = new RuntimeResolvedWorktreeCache()
    await cache.getSnapshot(async () => snapshotWith('first'), 60_000, 0)
    cache.invalidateResolved()
    await cache.getSnapshot(async () => snapshotWith('second'), 60_000, 0)

    expect(cache.peekLastKnown()?.worktrees.map((item) => item.id)).toEqual([
      'second::/work/second'
    ])
  })

  it('is null until a listing has resolved', () => {
    const cache = new RuntimeResolvedWorktreeCache()
    cache.invalidateResolved()

    expect(cache.peekLastKnown()).toBeNull()
  })
})
