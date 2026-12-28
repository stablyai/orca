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
