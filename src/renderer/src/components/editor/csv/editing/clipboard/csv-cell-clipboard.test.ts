import { expect, it } from 'vitest'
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
