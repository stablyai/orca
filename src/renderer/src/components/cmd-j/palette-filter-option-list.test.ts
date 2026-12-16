import { describe, expect, it } from 'vitest'
import {
  buildPaletteFilterOptionSearchText,
  rankPaletteFilterOptions
} from './palette-filter-option-list'
import type { PaletteFilterOption } from './palette-filter-options'

const option = (id: string, label: string, detail = ''): PaletteFilterOption => ({
  id,
  label,
  detail,
  count: 1,
  searchText: buildPaletteFilterOptionSearchText(label, detail)
})

describe('rankPaletteFilterOptions', () => {
  it('matches a decomposed stored repository name against composed typing', () => {
    const options = [
      option('nfd', '블로그'.normalize('NFD'), '/Users/me/블로그'.normalize('NFD')),
      option('other', 'notes')
    ]
    const ranked = rankPaletteFilterOptions({
      options,
      selectedIds: new Set(),
      query: '블로그',
      rankMode: 'popularity'
    })
    expect(ranked.ordered.map((entry) => entry.id)).toEqual(['nfd'])
  })

  it('matches a decomposed query against composed stored names', () => {
    const options = [option('cafe', 'Café', '/Users/me/Café'), option('other', 'notes')]
    const ranked = rankPaletteFilterOptions({
      options,
      selectedIds: new Set(),
      query: 'café'.normalize('NFD'),
      rankMode: 'popularity'
    })
    expect(ranked.ordered.map((entry) => entry.id)).toEqual(['cafe'])
  })
})
