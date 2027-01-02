import { expect, it } from 'vitest'
import {
  csvInspectionRows,
  csvRowChange,
  keepCsvRows,
  keepCsvSortOrder,
  remapCsvInspectionSelection,
  undoneCsvRowChange,
  type CsvInspectionSort,
  type CsvKeptRows,
  type CsvRowChange
} from './csv-inspection'
import { pendingCsvCellEdit } from './useCsvPendingCell'
import {
  mutateCsvTextDocument,
  parseCsvTextDocument,
  type CsvTableMutation,
  type CsvTextDocument
} from '@/lib/editor/csv/csv-text-document'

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

it('sorts scientific notation with a Unicode minus in the coefficient or exponent', () => {
  // Finnish exports use a decimal comma and U+2212 for both signs.
  const rows = [['reading'], ['−2,5E−4'], ['1E−5'], ['−5E−3'], ['2E−3']]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' }, 'fi-FI', ';')).toEqual([
    3, 1, 2, 4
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

it('sorts Danish krone amounts with a trailing period by value', () => {
  const rows = [['price'], ['1.250,50\u00a0kr.'], ['75,00\u00a0kr.'], ['900,00\u00a0kr.']]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' }, 'da-DK', ';')).toEqual([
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

it('sorts amounts with the code of a currency whose symbol is known by value', () => {
  for (const code of 'AUD BRL CAD CZK DKK HKD JPY NOK NZD PLN SEK'.split(' ')) {
    const rows = [['total'], [`${code} 1,250.50`], [`${code} 75.00`], [`-900.00 ${code}`]]
    expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' })).toEqual([3, 2, 1])
  }
})

it('sorts amounts with direction marks around the sign and currency by value', () => {
  // Hebrew number and USD formats insert invisible marks to position the sign and symbol.
  const rows = [
    ['amount', 'price'],
    ['\u200e-5', '\u200f\u200e-5.00\u00a0\u200f$'],
    ['20', '\u200f20.00\u00a0\u200f$'],
    ['\u200e-25', '\u200f\u200e-25.00\u00a0\u200f$']
  ]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' }, 'he-IL')).toEqual([
    3, 1, 2
  ])
  expect(csvInspectionRows(rows, '', { column: 1, direction: 'descending' }, 'he-IL')).toEqual([
    2, 1, 3
  ])
})

it('keeps padded numbers numeric through runs of direction marks', () => {
  const rows = [
    ['amount', 'price'],
    ['-5\u200e\u200f', '\u200e $-1.500'],
    ['\u200e -5e1', '$-2.500'],
    ['20', '$3.000']
  ]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' })).toEqual([2, 1, 3])
  expect(csvInspectionRows(rows, '', { column: 1, direction: 'ascending' })).toEqual([2, 1, 3])
})

it('sorts amounts with a fullwidth minus sign by value', () => {
  // Why: CJK exports write negative signs as U+FF0D; without it the whole column sorts as text.
  const rows = [['amount'], ['－0.5'], ['－0.25'], ['－300'], ['300'], ['1200']]
  expect(csvInspectionRows(rows, '', { column: 0, direction: 'ascending' })).toEqual([
    3, 1, 2, 4, 5
  ])
  const currency = [['amount'], ['－$1.500'], ['－$2.500'], ['$3.000']]
  expect(csvInspectionRows(currency, '', { column: 0, direction: 'ascending' })).toEqual([2, 1, 3])
})

function filteredRows(
  { rows, source, delimiter }: CsvTextDocument,
  filter: string,
  kept: CsvKeptRows
) {
  return csvInspectionRows(rows, filter, null, undefined, delimiter, kept, source)
}

it('keeps edited and added rows under a filter through undo and redo', () => {
  const parse = (source: string) => parseCsvTextDocument(source, ',')
  const before = parse('task\ntodo A\ntodo B\nclosed C\ntodo D\n')
  const file = parse('task\ntodo A\ndone B\nclosed C\ntodo D\n')
  const withAdded = parse('task\ntodo A\ndone B\nclosed C\nnew E\ntodo D\n')
  const withDeleted = parse('task\ndone B\nclosed C\nnew E\ntodo D\n')
  const added: CsvRowChange = { kind: 'insert', rows: [4] }
  const deleted: CsvRowChange = { kind: 'delete', rows: [1] }

  const afterEdit = keepCsvRows(undefined, before, { kind: 'edit', rows: [2] }, file.source)
  const afterAdd = keepCsvRows(afterEdit, file, added, withAdded.source)
  const afterDelete = keepCsvRows(afterAdd, withAdded, deleted, withDeleted.source)
  expect(filteredRows(withAdded, 'todo', afterAdd)).toEqual([1, 2, 4, 5])
  expect(filteredRows(withDeleted, 'todo', afterDelete)).toEqual([1, 3, 4])

  const undoneDelete = keepCsvRows(
    afterDelete,
    withDeleted,
    undoneCsvRowChange(deleted),
    withAdded.source
  )
  const undoneAdd = keepCsvRows(undoneDelete, withAdded, undoneCsvRowChange(added), file.source)
  const redoneAdd = keepCsvRows(undoneAdd, file, added, withAdded.source)
  expect(filteredRows(withAdded, 'todo', undoneDelete)).toEqual([1, 2, 4, 5])
  expect(filteredRows(file, 'todo', undoneAdd)).toEqual([1, 2, 4])
  expect(filteredRows(withAdded, 'todo', redoneAdd)).toEqual([1, 2, 4, 5])
})

it('keeps a filtered edit visible after moving a column', () => {
  const before = parseCsvTextDocument('color,count\nred,12\nblue,34\n', ',')
  const edited = parseCsvTextDocument('color,count\npink,12\nblue,34\n', ',')
  const kept = keepCsvRows(undefined, before, { kind: 'edit', rows: [1] }, edited.source)
  const move: CsvTableMutation = { kind: 'move-column', from: 0, to: 1 }
  const moved = parseCsvTextDocument(mutateCsvTextDocument(edited, move), ',')
  const afterMove = keepCsvRows(kept, edited, csvRowChange(move), moved.source)
  expect(filteredRows(moved, 'red', afterMove)).toEqual([1])
})

it('deletes only matching rows after another view reorders a filtered file', () => {
  const before = parseCsvTextDocument('color,count\nred,11\nblue,34\n', ',')
  const kept = keepCsvRows(
    undefined,
    before,
    { kind: 'edit', rows: [1] },
    'color,count\nred,12\nblue,34\n'
  )
  const reordered = parseCsvTextDocument('color,count\nblue,34\nred,12\n', ',')
  const visible = filteredRows(reordered, 'red', kept)
  const remaining = mutateCsvTextDocument(reordered, { kind: 'delete-rows', rows: visible ?? [] })
  expect({ visible, remaining }).toEqual({ visible: [2], remaining: 'color,count\nblue,34\n' })

  const edited = parseCsvTextDocument('color,count\nblue,34\npink,12\n', ',')
  const next = keepCsvRows(kept, reordered, { kind: 'edit', rows: [2] }, edited.source)
  expect(filteredRows(edited, 'red', next)).toEqual([2])
})

it('drops a retained edit when the same text is parsed with a different delimiter', () => {
  const before = parseCsvTextDocument('color,count\nred,12\nblue,34\n', ',')
  const source = 'color,count\npink,12\nblue,34\n'
  const kept = keepCsvRows(undefined, before, { kind: 'edit', rows: [1] }, source)
  expect(filteredRows(parseCsvTextDocument(source, ';'), 'red', kept)).toEqual([])
})

it('keeps an edited row in its place under a sort until another program changes the file', () => {
  const parse = (source: string) => parseCsvTextDocument(source, ',')
  const sort = { column: 0, direction: 'ascending' } as const
  const before = parse('priority\n1\n1\n2\n3\n')
  const file = parse('priority\n5\n1\n2\n3\n')
  const edited = keepCsvSortOrder(sort, before, { kind: 'edit', rows: [1] }, file.source)
  const shown = (kept: CsvInspectionSort, { rows, source, delimiter }: CsvTextDocument) =>
    csvInspectionRows(rows, '', kept, undefined, delimiter, undefined, source)
  expect(shown(edited, file)).toEqual([1, 2, 3, 4])

  const shorter = parse('priority\n5\n2\n3\n')
  const deleted = keepCsvSortOrder(edited, file, { kind: 'delete', rows: [2] }, shorter.source)
  expect(shown(deleted, shorter)).toEqual([1, 2, 3])
  const longer = parse('priority\n4\n5\n1\n2\n3\n')
  const added = keepCsvSortOrder(edited, file, { kind: 'insert', rows: [1] }, longer.source)
  expect(shown(added, longer)).toEqual([2, 3, 4, 5, 1])

  const rewritten = parse('priority\n9\n1\n2\n3\n')
  expect(shown(edited, rewritten)).toEqual([2, 3, 4, 1])
  const next = parse('priority\n9\n1\n2\n4\n')
  const editedNext = keepCsvSortOrder(edited, rewritten, { kind: 'edit', rows: [4] }, next.source)
  expect(shown(editedNext, next)).toEqual([2, 3, 4, 1])
})

it('keeps a record selected after another program changed the file, or nothing', () => {
  const view = (source: string) => ({
    document: parseCsvTextDocument(source, ','),
    inspectionRows: null
  })
  const before = view('guest,paid\nMia,no\nNoah,no\n')
  const cell = { row: 2, column: 1 }
  const rowIn = (after: string) =>
    remapCsvInspectionSelection({ anchor: cell, focus: cell }, before, view(after))?.focus.row

  expect(rowIn('guest,paid\nMia,no\nNoah,no\nIda,no\n')).toBe(2)
  expect(rowIn('guest,paid\nIda,no\nMia,no\nNoah,no\n')).toBe(3)
  expect(rowIn('guest,paid\nMia,no\nNoah,yes\n')).toBeUndefined()
  expect(rowIn('guest,paid\nNoah,no\nMia,no\nNoah,no\n')).toBeUndefined()
  // The same cells under other headings are other fields.
  expect(rowIn('paid,guest\nMia,no\nNoah,no\n')).toBeUndefined()
})

it('puts text typed in a cell only into the same cell after another program changed the file', () => {
  const parse = (source: string) => parseCsvTextDocument(source, ',')
  const rowIn = (after: string, before = 'guest,paid\nMia,no\nNoah,no\n') => {
    const position = { row: 2, column: 1 }
    const cell = { position, sourceRow: 2, opened: parse(before), wasDirty: false, value: 'yes' }
    return pendingCsvCellEdit(parse(after), cell)?.row
  }

  expect(rowIn('guest,paid\nMia,no\nNoah,no\nIda,no\n')).toBe(2)
  expect(rowIn('guest,paid\nIda,no\nMia,no\nNoah,no\n')).toBe(3)
  // The cell itself, its row or its column changed.
  expect(rowIn('guest,paid\nMia,no\nNoah,maybe\n')).toBe(-1)
  expect(rowIn('guest,paid\nMia,no\n')).toBe(-1)
  expect(rowIn('paid,guest\nMia,no\nNoah,no\n')).toBe(-1)
  // Equal rows or headings: the same place can now be another one.
  expect(rowIn('guest,paid\nNoah,no\nNoah,no\nNoah,no\n', 'guest,paid\nNoah,no\nNoah,no\n')).toBe(
    -1
  )
  expect(rowIn('day,day\nno,no\nyes,no\n', 'day,day\nno,no\nyes,no')).toBe(-1)
})
