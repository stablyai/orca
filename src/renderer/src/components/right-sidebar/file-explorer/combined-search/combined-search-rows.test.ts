import { expect, it } from 'vitest'
import type { SearchResult } from '../../../../../../shared/file-search/code-search-types'
import { createCombinedSearchRows, type CombinedSearchRowModel } from './combined-search-rows'

const EMPTY_TEXT: SearchResult = { files: [], totalMatches: 0, truncated: false }

function keys(model: CombinedSearchRowModel): string[] {
  return Array.from({ length: model.count }, (_, index) => model.getKey(index))
}

it('keeps an incomplete folder walk with no match out of No results', () => {
  const model = createCombinedSearchRows({
    names: { total: 0, matches: [] },
    folders: { total: 0, matches: [], truncated: true },
    textResult: EMPTY_TEXT,
    textRows: [],
    textPending: false
  })
  expect(keys(model)).toEqual(['section:folders', 'refine:folders', 'section:text', 'empty:text'])
})
