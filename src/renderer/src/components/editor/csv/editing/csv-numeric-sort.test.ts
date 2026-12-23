import { expect, it } from 'vitest'
import { csvInspectionRows } from './csv-inspection'

it('sorts decimals and negative numbers by value', () => {
  const cells = ['10', '1.5', 'N/A', '-5', '1.25', '-', '', '-10', '2e-3']
  const rows = [['amount'], ...cells.map((cell) => [cell])]
  const order = csvInspectionRows(rows, '', { column: 0, direction: 'ascending' }, 'en')

  expect(order?.map((row) => rows[row]?.[0])).toEqual([
    '',
    '-',
    '-10',
    '-5',
    '2e-3',
    '1.25',
    '1.5',
    '10',
    'N/A'
  ])
})
