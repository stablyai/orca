import { expect, it } from 'vitest'
import { cellsForInput } from './google-sheets'

it.each([
  [' =SUM(A1:A10)', "' =SUM(A1:A10)"],
  ['\t=IMPORTXML("https://example.test", "//a")', '\'\t=IMPORTXML("https://example.test", "//a")'],
  ['  +1+1', "'  +1+1"],
  ['\n- item', "'\n- item"],
  [' @SUM(A1:A2)', "' @SUM(A1:A2)"],
  ["'26 Q4", "''26 Q4"],
  ["'hello'", "''hello'"]
])(
  'escapes leading-whitespace formulas and leading apostrophes when formulas=false: %j',
  (raw, escaped) => {
    expect(cellsForInput([[raw]], false)).toEqual([[escaped]])
  }
)

it.each(['-42', '+3.14', ' -12.5', 'hello', " 'quoted", 123, true, null])(
  'leaves plain values and signed numbers unescaped when formulas=false: %j',
  (value) => {
    expect(cellsForInput([[value]], false)).toEqual([[value]])
  }
)

it('leaves formulas and apostrophes untouched when formulas=true', () => {
  expect(cellsForInput([[' =SUM(A1:A10)', "'26 Q4"]], true)).toEqual([[' =SUM(A1:A10)', "'26 Q4"]])
})
