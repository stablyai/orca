import { describe, expect, it } from 'vitest'
import {
  RuntimeResolvedWorktreeCache,
  type ResolvedWorktreeSnapshot
} from './runtime-resolved-worktree-cache'
import { resolvedWorktreeRow } from './resolved-worktree-row'

function snapshotWith(repoId: string): ResolvedWorktreeSnapshot {
  const worktree = resolvedWorktreeRow(`${repoId}::/work/${repoId}`, 'local', null, undefined)
  return {
    worktrees: worktree ? [worktree] : [],
    platformByRepoId: new Map(),
    scannedRepoKeys: new Set()
  }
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
