import { describe, expect, it } from 'vitest'
import {
  isCmdJPaletteQueryLongEnough,
  isCmdJPaletteSingleCharacterQuery,
  keepCmdJPaletteTitleStartCandidates,
  normalizeCmdJPaletteQuery
} from './palette-query-tokens'

describe('Cmd+J query characters', () => {
  it('applies the single-character policy to supplementary Han code points', () => {
    const query = normalizeCmdJPaletteQuery('\u{20000}')
    const candidates = [{ title: '\u{20000}a' }, { title: 'a\u{20000}' }]

    expect(isCmdJPaletteSingleCharacterQuery(query)).toBe(true)
    expect(isCmdJPaletteQueryLongEnough(query)).toBe(true)
    expect(keepCmdJPaletteTitleStartCandidates(query, candidates)).toEqual([
      { title: '\u{20000}a' }
    ])

    for (const mixedQuery of ['\u{20000}a', 'a\u{20000}']) {
      expect(isCmdJPaletteSingleCharacterQuery(mixedQuery)).toBe(false)
      expect(isCmdJPaletteQueryLongEnough(mixedQuery)).toBe(true)
      expect(keepCmdJPaletteTitleStartCandidates(mixedQuery, candidates)).toEqual(candidates)
    }
  })
})
