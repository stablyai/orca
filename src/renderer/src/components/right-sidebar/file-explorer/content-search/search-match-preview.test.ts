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

it.each([
  ['배포 전에 데이터베이스 마이그레이션 스크립트를 ', '…스크립트를 '],
  ['Статья описывает подробности реализации нового ', '…нового '],
  ['aaaaaaaaaaaaaaaaaaaaaaaaaaa𠮷bcdef ghijk ', '…ghijk '],
  ['aaaaaaaaaaaaaaaaaaaaaaaaaa❤️❤️❤️❤️❤️❤️', '…❤️❤️❤️❤️❤️❤️'],
  ['the deploy job is slow and the ', '…and the '],
  ['(foo barbazq ', '…foo barbazq '],
  ['エラーが発生した場合は処理を中断します。次に', '…は処理を中断します。次に']
])('opens shortened context on a whole word: %s', (before, expected) => {
  expect(
    getSearchMatchPreviewParts({
      line: 1,
      column: before.length + 1,
      matchLength: 14,
      lineContent: `${before}PREVIEW_TOKENS`
    }).before
  ).toBe(expected)
})
