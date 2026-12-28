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

it('sorts Swiss franc amounts with straight and curly thousands separators by value', () => {
  const rows = [['price'], ["CHF\u00a01'250.50"], ['CHF 99.00'], ['CHF 5.25'], ['CHF 1’000.25']]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' })).toEqual([3, 2, 4, 1])
})

it('uses apostrophe grouping to disambiguate amounts with three decimal places', () => {
  const rows = [['price'], ['CHF 1’000.500'], ['CHF 99.000']]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' })).toEqual([2, 1])
})
