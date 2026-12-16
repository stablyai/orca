import { describe, expect, it } from 'vitest'
import { filterSourceControlPathEntries, getSourceControlFileFilterState } from './file-filter'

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
