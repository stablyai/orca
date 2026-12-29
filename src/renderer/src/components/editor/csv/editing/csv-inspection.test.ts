import { expect, it } from 'vitest'
import { csvInspectionRows } from './csv-inspection'

it('sorts adjacent negative int64 values by their exact value', () => {
  const rows = [['amount'], ['-9223372036854775807'], ['-9223372036854775808'], ['0'], ['2']]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' })).toEqual([2, 1, 3, 4])
})

it('keeps distinct exponents when scores round to zero or infinity', () => {
  const rows = [['score'], ['9e-500'], ['1e-415'], ['0'], ['-9e400'], ['-1e401']]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' })).toEqual([
    5, 4, 3, 1, 2
  ])
})
