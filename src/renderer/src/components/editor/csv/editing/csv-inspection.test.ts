import { expect, it } from 'vitest'
import { csvInspectionRows } from './csv-inspection'

const int64Rows = [['amount'], ['-9223372036854775807'], ['-9223372036854775808'], ['0'], ['2']]

it.each([
  { direction: 'ascending' as const, rows: [2, 1, 3, 4] },
  { direction: 'descending' as const, rows: [4, 3, 1, 2] }
])('sorts adjacent int64 values exactly when sorting $direction', ({ direction, rows }) => {
  expect(csvInspectionRows(int64Rows, '', { column: 0, direction })).toEqual(rows)
})

it('keeps integers beyond the safe range distinct and common values in numeric order', () => {
  const rows = [['v'], ['-9007199254740993'], ['-9007199254740992'], ['1.25'], ['1.5'], ['10']]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' })).toEqual([
    1, 2, 3, 4, 5
  ])
})
