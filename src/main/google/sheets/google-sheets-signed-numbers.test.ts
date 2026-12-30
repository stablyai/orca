import { expect, test } from 'vitest'
import { cellsForInput } from './google-sheets'

test('keeps signed decimal and exponent literals numeric without admitting expressions', () => {
  expect(
    cellsForInput(
      [['-1e3', '+.5', '-2.E-4', '=1+1', '+SUM(A1:A2)', '-1+2', '@SUM(A1:A2)', '-1e3+4']],
      false
    )
  ).toEqual([
    ['-1e3', '+.5', '-2.E-4', "'=1+1", "'+SUM(A1:A2)", "'-1+2", "'@SUM(A1:A2)", "'-1e3+4"]
  ])
})
