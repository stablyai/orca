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
  const rows = [['price'], ["CHF\u00a01'250.500"], ['CHF 99.000'], ['CHF 5.250'], ['CHF 1’000.250']]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' })).toEqual([3, 2, 4, 1])
})

it('sorts Indian grouping as whole amounts even in a semicolon file', () => {
  const rows = [['price'], ['₹1,25,000'], ['₹999'], ['₹25,000'], ['₹1,23,45,678']]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' }, 'en-IN', ';')).toEqual([
    2, 3, 1, 4
  ])
})
