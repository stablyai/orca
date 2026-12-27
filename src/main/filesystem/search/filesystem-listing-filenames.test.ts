import { describe, expect, it } from 'vitest'
import { splitFileNameFilterTokens } from '#shared/file-listing/file-name-filter-tokens'
import { createListingNameMatcher, readListingFilenameChunk } from './filesystem-listing-filenames'

describe('listingNameMatcher', () => {
  it('matches a final-sigma stem query against a path whose sigma precedes the extension', () => {
    // Σ lowercases to final ς only at the end of a word, so the query 'ΟΔΗΓΙΕΣ' folds its ς to σ
    // while the path's Σ precedes '.md' and lowercases to medial σ. Both sides must fold to agree.
    const matcher = createListingNameMatcher(splitFileNameFilterTokens('ΟΔΗΓΙΕΣ'))
    if (!matcher) {
      throw new Error('matcher missing for a non-empty token list')
    }
    const stopsOnMatch = readListingFilenameChunk(
      'docs/ΟΔΗΓΙΕΣ.md\0',
      true,
      (path, lower, composed) => matcher.matches(path, lower, composed)
    )
    expect(stopsOnMatch).toBe(true)
    const skipsOtherNames = readListingFilenameChunk(
      'src/notes.md\0',
      true,
      (path, lower, composed) => matcher.matches(path, lower, composed)
    )
    expect(skipsOtherNames).toBe(false)
  })
})
