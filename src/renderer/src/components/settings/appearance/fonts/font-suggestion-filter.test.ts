import { describe, expect, it } from 'vitest'
import { filterFontSuggestions } from './font-suggestion-filter'

describe('filterFontSuggestions', () => {
  it('matches lowercase queries against font names beginning with capital İ', () => {
    expect(filterFontSuggestions(['İnce'], 'ince')).toEqual(['İnce'])
  })
})
