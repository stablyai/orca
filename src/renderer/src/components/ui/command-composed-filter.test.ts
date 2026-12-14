import { defaultFilter } from 'cmdk'
import { describe, expect, it } from 'vitest'
import { composedCommandFilter } from './command-composed-filter'

describe('composedCommandFilter', () => {
  it('finds a name stored decomposed (NFD) when typed composed', () => {
    const decomposed = 'Café Notes'.normalize('NFD')
    expect(composedCommandFilter(decomposed, 'Café')).toBeGreaterThan(0)
  })

  it('finds a name stored composed when typed decomposed', () => {
    expect(composedCommandFilter('Café Notes', 'Café'.normalize('NFD'))).toBeGreaterThan(0)
  })

  it('finds a decomposed keyword from a composed query', () => {
    const decomposed = 'Café Notes'.normalize('NFD')
    expect(composedCommandFilter('42', 'Café', [decomposed])).toBeGreaterThan(0)
  })

  it('finds an all-caps Greek name typed in lowercase', () => {
    // Σ lowercases to final ς at the end of a word, but typing the lowercase word gives σ.
    expect(defaultFilter('ΟΔΗΓΙΕΣ', 'οδηγιεσ')).toBe(0)
    expect(composedCommandFilter('ΟΔΗΓΙΕΣ', 'οδηγιεσ')).toBeGreaterThan(0)
  })

  it('still matches a decomposed name from an ASCII query', () => {
    const decomposed = 'Café Notes'.normalize('NFD')
    expect(composedCommandFilter(decomposed, 'cafe')).toBeGreaterThan(0)
    expect(composedCommandFilter(decomposed, 'cafe')).toBe(defaultFilter(decomposed, 'cafe'))
  })

  it('keeps cmdk scores identical whenever the plain match hits', () => {
    const cases: [string, string, string[]?][] = [
      ['Sprint Board', 'SB'],
      ['Sprint Board', 'sb'],
      ['My Open Issues', 'Open'],
      ['Café Notes', 'Café'],
      ['42', 'BUG', ['Bug triage']],
      ['Café Notes', 'zebra']
    ]
    for (const [value, search, keywords] of cases) {
      expect(composedCommandFilter(value, search, keywords)).toBe(
        defaultFilter(value, search, keywords)
      )
    }
  })
})
