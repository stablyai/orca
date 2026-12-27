import { expect, it } from 'vitest'
import { csvInspectionRows } from './csv-inspection'

it('sorts adjacent negative int64 values by their exact value', () => {
  const rows = [['amount'], ['-9223372036854775807'], ['-9223372036854775808'], ['0'], ['2']]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' })).toEqual([2, 1, 3, 4])
})
