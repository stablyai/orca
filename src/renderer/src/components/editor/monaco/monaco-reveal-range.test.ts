import { expect, it } from 'vitest'
import { locateDiskMatch } from './monaco-reveal-range'

it('never selects text that was not searched for when the editor has unsaved edits', () => {
  const position = { line: 5, column: 10, matchLength: 5 }
  const second = { ...position, lineContent: '  return total\r' }
  const match = { match: second, fileMatches: [{ ...second, line: 2 }, second] }
  const disk = [
    'function ship() {',
    '  return total',
    '}',
    'function pay() {',
    '  return total',
    '}'
  ]
  const renamed = disk.map((line) => line.replace('total', 'price'))

  expect(locateDiskMatch(disk, position, match)).toEqual(position)
  expect(locateDiskMatch(['// a', '// b', ...disk], position, match)).toEqual({
    line: 7,
    column: 10,
    matchLength: 5
  })
  expect(locateDiskMatch(renamed, position, match)).toEqual({ line: 5, column: 10, matchLength: 0 })
})

it('follows a clipped CRLF match to its shifted line, keeping a literal trailing ellipsis', () => {
  const targetLine = `${'x'.repeat(520)} return total …`
  const otherLine = `${'x'.repeat(520)} return total next`
  const position = { line: 2, column: 529, matchLength: 5 }
  const clipped = {
    ...position,
    lineContent: `…${'x'.repeat(484)} return total …\r`,
    displayColumn: 494,
    displayMatchLength: 5
  }

  expect(
    locateDiskMatch(['// a', '// b', otherLine, targetLine], position, {
      match: clipped,
      fileMatches: [clipped]
    })
  ).toEqual({ line: 4, column: 529, matchLength: 5 })
})
