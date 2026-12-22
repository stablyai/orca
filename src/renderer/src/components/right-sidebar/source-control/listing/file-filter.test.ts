import { describe, expect, it } from 'vitest'
import {
  filterSourceControlPathEntries,
  getSourceControlFileFilterState,
  summarizeFilteredSourceControlScope
} from './file-filter'

describe('filterSourceControlPathEntries', () => {
  it('matches composed queries against macOS-decomposed paths and keeps plain hits', () => {
    const entries = [
      { path: 'docs/한글.md'.normalize('NFD') },
      { path: 'src/Café.ts'.normalize('NFD') }
    ]
    const match = (query: string): string[] =>
      filterSourceControlPathEntries(entries, getSourceControlFileFilterState(query)).map(
        (entry) => entry.path
      )

    expect(match('한글')).toEqual([entries[0].path])
    expect(match('café')).toEqual([entries[1].path])
    expect(match('cafe')).toEqual([entries[1].path])
  })
})

describe('summarizeFilteredSourceControlScope', () => {
  it('deduplicates overlapping uncommitted and branch paths and reports hidden counts', () => {
    const entries = [
      { path: 'pkg/service/handler.go' },
      { path: 'generated/types.go' },
      { path: 'pkg/service/handler_test.go' }
    ]
    const branchEntries = [
      { path: 'pkg/service/handler.go' },
      { path: 'pkg/mock/fake.go' },
      { path: 'cmd/main.go' }
    ]
    const filter = getSourceControlFileFilterState({
      query: '',
      excludePattern: '**/generated/**,**test.go,**/mock/**',
      excludeEnabled: true
    })

    expect(
      summarizeFilteredSourceControlScope({
        changeScopeKind: 'all',
        entries,
        branchEntries,
        filteredBranchCount: 2,
        filter
      })
    ).toEqual({
      totalScopedFileCount: 5,
      visibleScopedFileCount: 2,
      hiddenScopedFileCount: 3
    })

    expect(
      summarizeFilteredSourceControlScope({
        changeScopeKind: 'uncommitted',
        entries,
        branchEntries,
        filteredBranchCount: 0,
        filter
      })
    ).toEqual({
      totalScopedFileCount: 3,
      visibleScopedFileCount: 1,
      hiddenScopedFileCount: 2
    })
  })
})
