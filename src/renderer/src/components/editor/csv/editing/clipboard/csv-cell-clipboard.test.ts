import { expect, it } from 'vitest'
import { CSV_RECORD_BYTES } from '@/lib/editor/csv/csv-byte-index'
import { mutateCsvTextDocument, parseCsvTextDocument } from '@/lib/editor/csv/csv-text-document'
import { copyCsvSelection, pasteCsvSelection } from './csv-cell-clipboard'

const rows = [['name'], ['Smith, John'], ['']]

it.each([
  { anchor: { row: 1, column: 0 }, focus: { row: 1, column: 0 }, text: 'Smith, John' },
  { anchor: { row: 0, column: 0 }, focus: { row: 2, column: 0 }, text: 'name\nSmith, John\n""' }
])('copies $anchor to $focus as TSV that pastes back unchanged', ({ anchor, focus, text }) => {
  const selection = { anchor, focus }
  const copied = copyCsvSelection(selection, rows, null)
  expect(copied).toBe(text)
  const pasted = pasteCsvSelection(copied, selection, rows, 1, null)
  expect(pasted.map(({ row, column, value }) => [row, column, value])).toEqual(
    rows.slice(anchor.row, focus.row + 1).map(([value], index) => [anchor.row + index, 0, value])
  )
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
  expect(() => paste(`${copied}xx`)).toThrow('CSV record is too large')
})
