import { expect, it } from 'vitest'
import { getWorktreeSymlinkPathFilterState } from './directory-path-suggestion-filter'

it('finds a macOS-decomposed folder from composed text and returns its on-disk name', () => {
  const suggestions = [
    { name: '한글폴더'.normalize('NFD'), isDirectory: true },
    { name: 'Docs', isDirectory: true }
  ]
  const find = (query: string): string[] =>
    getWorktreeSymlinkPathFilterState({ query, suggestions, existingPaths: [] }).filtered.map(
      (entry) => entry.name
    )
  expect(find('글폴'.normalize('NFC'))).toEqual(['한글폴더'.normalize('NFD')])
  expect(find('DOC')).toEqual(['Docs'])
})
