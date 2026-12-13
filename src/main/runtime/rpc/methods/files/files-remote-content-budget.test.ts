import { describe, expect, it } from 'vitest'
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

    const budget = Buffer.byteLength(JSON.stringify(entries.slice(0, 5)), 'utf8')
    const trimmed = fitDirPageWithinRemoteBudget(fullPage, budget)
    expect(trimmed.hasMore).toBe(true)
    expect(trimmed.entries).toEqual(entries.slice(0, 5))
  })
})
