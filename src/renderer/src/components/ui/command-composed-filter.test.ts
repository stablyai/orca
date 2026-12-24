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

  it('still matches a decomposed name from an ASCII query', () => {
    const decomposed = 'Café Notes'.normalize('NFD')
    expect(composedCommandFilter(decomposed, 'cafe')).toBeGreaterThan(0)
    expect(composedCommandFilter(decomposed, 'cafe')).toBe(defaultFilter(decomposed, 'cafe'))
  })

  it('finds an all-caps Greek name whose word-final sigma is typed as σ', () => {
    expect(composedCommandFilter('ΟΔΗΓΙΕ\u03a3', 'οδηγιε\u03c3')).toBeGreaterThan(0)
    expect(composedCommandFilter('42', 'οδηγιε\u03c3', ['ΟΔΗΓΙΕ\u03a3'])).toBeGreaterThan(0)
    // The query folds ς, so the decomposed name must fold too or this composed spelling stops matching.
    const decomposed = 'Οδηγίε\u03c2'.normalize('NFD')
    expect(composedCommandFilter(decomposed, 'οδηγίε\u03c2')).toBeGreaterThan(0)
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
