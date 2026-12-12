import { describe, expect, it } from 'vitest'
import type { GitBranchChangeEntry } from '../../../../../../shared/git/diff/git-diff-compare-types'
import { getCombinedDiffFileTreeEntriesMatchingStaticFilters } from './combined-diff-file-tree-filter'

describe('getCombinedDiffFileTreeEntriesMatchingStaticFilters', () => {
  it('matches composed queries against macOS-decomposed paths and keeps plain hits', () => {
    const entries: GitBranchChangeEntry[] = [
      { path: 'docs/한글.md'.normalize('NFD'), status: 'modified' },
      { path: 'src/Café.ts'.normalize('NFD'), status: 'modified' }
    ]
    const match = (query: string): string[] =>
      getCombinedDiffFileTreeEntriesMatchingStaticFilters({
        entries,
        query,
        excludedExtensions: new Set()
      }).map((entry) => entry.path)

    expect(match('한글')).toEqual([entries[0].path])
    expect(match('café')).toEqual([entries[1].path])
    expect(match('cafe')).toEqual([entries[1].path])
  })
})
