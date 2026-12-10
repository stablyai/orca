import { expect, it } from 'vitest'
import { csvInspectionRows, csvSourceRow, remapCsvSelectionRows } from './csv-inspection'

it('keeps the selection on the same source rows after an edit re-sorts the view', () => {
  const sort = { column: 0, direction: 'ascending' } as const
  const before = csvInspectionRows([['name'], ['Ada'], ['Bea'], ['Cy']], '', sort)
  // Renaming Ada to Zed moves that row from the top of the sorted view to the bottom.
  const after = csvInspectionRows([['name'], ['Zed'], ['Bea'], ['Cy']], '', sort)
  const cell = (row: number) => ({ anchor: { row, column: 0 }, focus: { row, column: 0 } })

  const followed = remapCsvSelectionRows(cell(1), before, after)
  expect(csvSourceRow(followed!.focus.row, after)).toBe(csvSourceRow(1, before))

  // Bea + Cy stay adjacent; Ada + Bea are split apart, so only the column survives.
  const pair = (a: number, b: number) => ({
    anchor: { row: a, column: 0 },
    focus: { row: b, column: 0 }
  })
  expect(remapCsvSelectionRows(pair(2, 3), before, after)).toEqual(pair(1, 2))
  expect(remapCsvSelectionRows(pair(1, 2), before, after)).toEqual(pair(0, 0))
})
