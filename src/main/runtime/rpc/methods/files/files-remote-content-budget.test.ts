import { describe, expect, it, vi } from 'vitest'
import { DirListingPageCache } from './files-read-dir-page'
import { fitDirPageWithinRemoteBudget } from './files-remote-content-budget'

describe('fitDirPageWithinRemoteBudget', () => {
  it('returns the page unchanged when within budget and shrinks oversized pages while setting hasMore', () => {
    const entries = Array.from({ length: 20 }, (_, index) => ({
      name: `file-${String(index).padStart(2, '0')}.ts`,
      isDirectory: false,
      isSymlink: false,
      mtimeMs: 1_700_000_000_000 + index,
      birthtimeMs: 1_690_000_000_000 + index
    }))
    const fullPage = { entries, hasMore: false, total: entries.length }
    expect(fitDirPageWithinRemoteBudget(fullPage, undefined)).toBe(fullPage)
    expect(fitDirPageWithinRemoteBudget(fullPage, 100_000)).toBe(fullPage)

    const budget = Buffer.byteLength(JSON.stringify(entries.slice(5, 10)), 'utf8') + 16
    const trimmed = fitDirPageWithinRemoteBudget(fullPage, budget)
    expect(trimmed.hasMore).toBe(true)
    expect(trimmed.entries).toEqual(entries.slice(0, 5))
  })

  it('keeps the cached directory listing when page fitting creates a continuation page', async () => {
    const entries = Array.from({ length: 10 }, (_, index) => ({
      name: `file-${String(index).padStart(2, '0')}.ts`,
      isDirectory: false,
      isSymlink: false,
      mtimeMs: 1_700_000_000_000 + index,
      birthtimeMs: 1_690_000_000_000 + index
    }))
    const budget = Buffer.byteLength(JSON.stringify(entries.slice(5, 10)), 'utf8') + 16
    const cache = new DirListingPageCache()
    const list = vi.fn(async () => entries)

    const first = await cache.readPage(
      'conn-1',
      { worktree: '/repo', relativePath: '', limit: 10, includeMetadata: true },
      list,
      (page) => fitDirPageWithinRemoteBudget(page, budget)
    )
    expect(first.hasMore).toBe(true)
    expect(first.entries).toHaveLength(5)

    const lastEntry = first.entries.at(-1)!
    const second = await cache.readPage(
      'conn-1',
      {
        worktree: '/repo',
        relativePath: '',
        after: {
          isDirectory: lastEntry.isDirectory,
          name: lastEntry.name
        },
        limit: 10,
        includeMetadata: true
      },
      list,
      (page) => fitDirPageWithinRemoteBudget(page, budget)
    )
    expect(second.hasMore).toBe(false)
    expect(second.entries).toHaveLength(5)
    expect(list).toHaveBeenCalledTimes(1)
  })
})
