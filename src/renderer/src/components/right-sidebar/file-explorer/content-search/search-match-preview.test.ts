import { expect, it } from 'vitest'
import { getSearchMatchPreviewParts } from './search-match-preview'

it('keeps valid Unicode when the context limit lands inside a surrogate pair', () => {
  const before = `${'x'.repeat(20)}😀abcdefghijk`
  expect(
    getSearchMatchPreviewParts({
      line: 1,
      column: before.length + 1,
      matchLength: 6,
      lineContent: `${before}needle!`
    })
  ).toEqual({ before: '…abcdefghijk', match: 'needle', after: '!' })
})
