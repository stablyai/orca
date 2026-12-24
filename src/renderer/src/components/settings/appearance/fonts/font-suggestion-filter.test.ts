import { describe, expect, it } from 'vitest'
import { filterFontSuggestions } from './font-suggestion-filter'

describe('filterFontSuggestions', () => {
  it('finds a font name stored decomposed (NFD) from a composed query', () => {
    const cafe = 'Café Sans'.normalize('NFD')
    const hangul = '한글체'.normalize('NFD')
    expect(filterFontSuggestions([cafe, 'Other'], 'Café'.normalize('NFC'))).toEqual([cafe])
    expect(filterFontSuggestions([hangul, 'Other'], '한글'.normalize('NFC'))).toEqual([hangul])
    expect(filterFontSuggestions([cafe, 'Other'], 'cafe')).toEqual([cafe])
  })
})
