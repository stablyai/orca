import { expect, it } from 'vitest'
import { CSV_RECORD_BYTES } from '@/lib/editor/csv/csv-byte-index'
import { mutateCsvTextDocument, parseCsvTextDocument } from '@/lib/editor/csv/csv-text-document'
import { copyCsvSelection, pasteCsvSelection } from './csv-cell-clipboard'

const rows = [['name'], ['Smith, John'], [''], ['5" pipe'], ['"A" grade']]

it.each([
  { anchor: { row: 1, column: 0 }, focus: { row: 1, column: 0 }, text: 'Smith, John' },
  { anchor: { row: 0, column: 0 }, focus: { row: 2, column: 0 }, text: 'name\nSmith, John\n""' },
  // Only a quote at the start of a cell opens a quoted field.
  { anchor: { row: 3, column: 0 }, focus: { row: 4, column: 0 }, text: '5" pipe\n"""A"" grade"' }
])('copies $anchor to $focus as TSV that pastes back unchanged', ({ anchor, focus, text }) => {
  const selection = { anchor, focus }
  const copied = copyCsvSelection(selection, rows, null)
  expect(copied).toBe(text)
  const pasted = pasteCsvSelection(copied, selection, rows, 1, null)
  expect(pasted.map(({ row, column, value }) => [row, column, value])).toEqual(
    rows.slice(anchor.row, focus.row + 1).map(([value], index) => [anchor.row + index, 0, value])
  )
})

it('preserves cells omitted from a short pasted row but clears an explicit empty field', () => {
  const doc = parseCsvTextDocument('Item,Stock\nTea,10\nCoffee,25\nCocoa,14', ',')
  const anchor = { row: 1, column: 0 }
  const selection = { anchor, focus: anchor }
  const edits = pasteCsvSelection('Tea\t12\nDecaf\nCacao\t', selection, doc.rows, 2, null)
  expect(mutateCsvTextDocument(doc, { kind: 'cells', edits })).toBe(
    'Item,Stock\nTea,12\nDecaf,25\nCacao,'
  )
})

it.each([
  [
    '"Desk lamp\t10\nCable\t20',
    [
      ['"Desk lamp', '10'],
      ['Cable', '20']
    ]
  ],
  [
    '"A" grade\t10\n"two\nlines"\t"B""C"',
    [
      ['"A" grade', '10'],
      ['two\nlines', 'B"C']
    ]
  ]
])('keeps literal quotes and cell boundaries when pasting %j', (text, expected) => {
  const doc = parseCsvTextDocument('Label,Qty\nA,4\nB,6', ',')
  const selection = { anchor: { row: 1, column: 0 }, focus: { row: 2, column: 1 } }
  const edits = pasteCsvSelection(text, selection, doc.rows, 2, null)
  const saved = mutateCsvTextDocument(doc, { kind: 'cells', edits })
  expect(parseCsvTextDocument(saved, ',').rows.slice(1)).toEqual(expected)
})

it('pastes a CSV row that exceeds the record limit only as clipboard TSV', () => {
  // Each tab forces TSV quoting, so the copy is 4 bytes longer than the CSV record.
  const value = `\t${'x'.repeat(CSV_RECORD_BYTES / 2 - 2)}`
  const cells = [value, value]
  const source = parseCsvTextDocument(cells.join(','), ',')
  const destination = parseCsvTextDocument(',', ',')
  const anchor = { row: 0, column: 0 }
  const copied = copyCsvSelection({ anchor, focus: { row: 0, column: 1 } }, source.rows, null)
  expect(copied.length).toBe(CSV_RECORD_BYTES + 3)
  const paste = (text: string): string =>
    mutateCsvTextDocument(destination, {
      kind: 'cells',
      edits: pasteCsvSelection(text, { anchor, focus: anchor }, destination.rows, 2, null)
    })
  expect(paste(copied)).toBe(source.source)
  // Grow the last field inside its closing quote so the row still has exactly two cells.
  expect(() => paste(`${copied.slice(0, -1)}xx"`)).toThrow('CSV record is too large')
})
