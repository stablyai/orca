import { expect, it } from 'vitest'
import { splitFileNameFilterTokens } from '#shared/file-listing/file-name-filter-tokens'
import { createListingNameMatcher, readListingFilenameChunk } from './filesystem-listing-filenames'

// The host drops unmatched names from capped listings, so a miss here hides the file entirely.
it.each([
  ['docs/ΟΔΗΓΙΕΣ.md', 'ΟΔΗΓΙΕΣ', true],
  ['docs/οδηγιες.md', 'οδηγιες', true],
  ['docs/οδηγιες.md', 'ΟΔΗΓΙΕΣ', true],
  ['src/notes.md', 'ΟΔΗΓΙΕΣ', false]
])('filters %s by the Greek query %s', (path, query, expected) => {
  const matcher = createListingNameMatcher(splitFileNameFilterTokens(query))
  expect(
    readListingFilenameChunk(
      `${path}\0`,
      true,
      (name, isLowercase, isComposed) => matcher?.matches(name, isLowercase, isComposed) === true
    )
  ).toBe(expected)
})

it.each([
  ['docs/İstanbul.md', 'istanbul', true],
  ['docs/istanbul.md', 'İstanbul', true],
  ['docs/ıstanbul.md', 'istanbul', true],
  ['docs/İstanbul.md', 'ıstanbul', true],
  ['src/notes.md', 'istanbul', false]
])('filters %s by the Turkish query %s', (path, query, expected) => {
  const matcher = createListingNameMatcher(splitFileNameFilterTokens(query))
  expect(
    readListingFilenameChunk(
      `${path}\0`,
      matcher?.usesUnicode === true,
      (name, isLowercase, isComposed) => matcher?.matches(name, isLowercase, isComposed) === true
    )
  ).toBe(expected)
})
