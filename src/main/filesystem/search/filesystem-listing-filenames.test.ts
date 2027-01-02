import { expect, it } from 'vitest'
import { splitFileNameFilterTokens } from '#shared/file-listing/file-name-filter-tokens'
import { createListingNameMatcher, readListingFilenameChunk } from './filesystem-listing-filenames'

// The host drops unmatched names from capped listings, so a miss here hides the file entirely.
it.each([
  ['docs/ΟΔΗΓΙΕΣ.md', 'ΟΔΗΓΙΕΣ', true],
  ['docs/οδηγιες.md', 'οδηγιες', true],
  ['docs/οδηγιες.md', 'ΟΔΗΓΙΕΣ', true],
  ['src/notes.md', 'ΟΔΗΓΙΕΣ', false],
  ['docs/İstanbul.md', 'istanbul', true],
  ['docs/ışık.md', 'IŞIK', true],
  // Why: a typed `./src/` kept its `./`, which no root-relative listed path contains.
  ['src/app.ts', './src/', true],
  ['src/app.ts', './src/app.ts', true]
])('filters %s by the query %s', (path, query, expected) => {
  const matcher = createListingNameMatcher(splitFileNameFilterTokens(query))
  expect(
    readListingFilenameChunk(
      `${path}\0`,
      true,
      (name, isLowercase, isComposed) => matcher?.matches(name, isLowercase, isComposed) === true
    )
  ).toBe(expected)
})
