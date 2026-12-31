import { expect, it } from 'vitest'
import { csvInspectionRows, keepCsvRows } from './csv-inspection'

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

it('sorts Brazilian real amounts by value when the currency symbol includes a letter', () => {
  const rows = [['price'], ['R$\u00a01.250,50'], ['R$\u00a075,00'], ['R$\u00a0900,00']]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' }, 'pt-BR', ';')).toEqual([
    2, 3, 1
  ])
})

it('sorts space-padded dollar amounts by value', () => {
  // Why: column-aligned reports pad `$  5.00`, and one padded cell made the whole column sort as text.
  const rows = [['amount'], ['$  5.00'], ['$-25.00'], ['$ 10.00']]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' })).toEqual([2, 1, 3])
})

it('sorts yuan amounts by value with the currency code or the qualified symbol', () => {
  const rows = [
    ['total', 'invoice'],
    ['CNY\u00a01,250.00', 'CN¥1,250.00'],
    ['CNY\u00a075.00', 'CN¥75.00'],
    ['CNY\u00a0900.00', 'CN¥900.00']
  ]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' })).toEqual([2, 3, 1])
  expect(csvInspectionRows(rows, '', { column: 1, direction: 'ascending' })).toEqual([2, 3, 1])
})

it('keeps edited and added rows under a filter while other rows come and go', () => {
  const rows = [['status'], ['done'], ['open'], [''], ['closed'], ['open']]
  const edited = keepCsvRows([], 5, {
    kind: 'cells',
    edits: [{ row: 1, column: 0, value: 'done' }]
  })
  const added = keepCsvRows(edited, 5, { kind: 'insert-rows', at: 3, rows: [['']] })
  const deleted = keepCsvRows(added, 6, { kind: 'delete-rows', rows: [2] })
  const shown = (kept: readonly boolean[], file = rows) =>
    csvInspectionRows(file, 'open', null, undefined, undefined, kept)

  expect(shown(added)).toEqual([1, 2, 3, 5])
  expect(shown(deleted, rows.toSpliced(2, 1))).toEqual([1, 2, 4])
  // Undoing the added row leaves marks that no longer fit.
  expect(shown(added, rows.toSpliced(3, 1))).toEqual([2, 4])
})
