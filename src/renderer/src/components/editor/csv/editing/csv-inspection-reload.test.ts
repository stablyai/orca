import { describe, expect, it } from 'vitest'
import { parseCsvTextDocument } from '../document/csv-text-document'
import { csvInspectionRows, csvSourceRow, remapCsvInspectionSelection } from './csv-inspection'
import type { CsvCellSelection } from '../grid/csv-cell-selection'

const at = (row: number, column = 0): CsvCellSelection => ({
  anchor: { row, column },
  focus: { row, column }
})

describe('remapCsvInspectionSelection', () => {
  it('clears a selection when its record moved to a different row after a reload', () => {
    const before = parseCsvTextDocument('name,total\nAlice,10\nBob,20\n', ',')
    const after = parseCsvTextDocument('name,total\nCarol,30\nAlice,10\nBob,20\n', ',')
    const selection = at(2)

    expect(
      remapCsvInspectionSelection(
        selection,
        { document: before, inspectionRows: null },
        { document: after, inspectionRows: null }
      )
    ).toBeNull()
  })

  it('keeps a selection when a reload does not change the parsed rows', () => {
    const before = parseCsvTextDocument('name,total\nAlice,10\nBob,20\n', ',')
    const after = parseCsvTextDocument('name,total\nAlice,10\nBob,20\n', ',')

    expect(
      remapCsvInspectionSelection(
        at(1),
        { document: before, inspectionRows: null },
        { document: after, inspectionRows: null }
      )
    ).toEqual(at(1))
  })

  it('keeps a selection when only line endings change across a reload', () => {
    const before = parseCsvTextDocument('name,total\nAlice,10\nBob,20\n', ',')
    const after = parseCsvTextDocument('name,total\r\nAlice,10\r\nBob,20\r\n', ',')

    expect(
      remapCsvInspectionSelection(
        at(1),
        { document: before, inspectionRows: null },
        { document: after, inspectionRows: null }
      )
    ).toEqual(at(1))
  })

  it('clears a selection whose row now holds a different record after a reload', () => {
    // Issue #75324: the rows swap on disk, the view row keeps pointing at the first data row.
    const before = parseCsvTextDocument('name,total\nAlice,10\nBob,20\n', ',')
    const after = parseCsvTextDocument('name,total\nBob,20\nAlice,10\n', ',')

    expect(
      remapCsvInspectionSelection(
        at(1),
        { document: before, inspectionRows: null },
        { document: after, inspectionRows: null }
      )
    ).toBeNull()
  })

  it('clears a multi-row selection when any covered record changed across a reload', () => {
    const before = parseCsvTextDocument('name,total\nAlice,10\nBob,20\nCara,30\n', ',')
    const after = parseCsvTextDocument('name,total\nCara,30\nBob,20\nAlice,10\n', ',')

    expect(
      remapCsvInspectionSelection(
        { anchor: { row: 1, column: 0 }, focus: { row: 2, column: 0 } },
        { document: before, inspectionRows: null },
        { document: after, inspectionRows: null }
      )
    ).toBeNull()
  })

  it('clears a selection when sort order changes across a reload that swapped records', () => {
    const before = parseCsvTextDocument('name,total\nAlice,10\nBob,20\n', ',')
    const after = parseCsvTextDocument('name,total\nBob,20\nAlice,10\n', ',')
    const previous = csvInspectionRows(before.rows, '', { column: 0, direction: 'ascending' })
    const next = csvInspectionRows(after.rows, '', { column: 0, direction: 'descending' })
    const selection = at(csvSourceRow(2, previous))

    // "Alice" held view row 2 before; the reload swapped the records under the view.
    expect(
      remapCsvInspectionSelection(
        selection,
        { document: before, inspectionRows: previous },
        { document: after, inspectionRows: next }
      )
    ).toBeNull()
  })

  it('clears a selection whose row number exceeds the reloaded table', () => {
    const before = parseCsvTextDocument('name,total\nAlice,10\nBob,20\n', ',')
    const after = parseCsvTextDocument('name,total\nBob,20\n', ',')

    expect(
      remapCsvInspectionSelection(
        at(2),
        { document: before, inspectionRows: null },
        { document: after, inspectionRows: null }
      )
    ).toBeNull()
  })

  it('keeps the header selection across a reload', () => {
    const before = parseCsvTextDocument('name,total\nAlice,10\n', ',')
    const after = parseCsvTextDocument('name,total\nBob,20\n', ',')

    expect(
      remapCsvInspectionSelection(
        at(0),
        { document: before, inspectionRows: null },
        { document: after, inspectionRows: null }
      )
    ).toEqual(at(0))
  })

  it('returns null without a selection', () => {
    const doc = parseCsvTextDocument('name,total\nAlice,10\n', ',')

    expect(
      remapCsvInspectionSelection(
        null,
        { document: doc, inspectionRows: null },
        { document: doc, inspectionRows: null }
      )
    ).toBeNull()
  })

  it('keeps a record whose cells are unchanged while unrelated text shifts the offsets', () => {
    const before = parseCsvTextDocument('name,total\nAlice,10\nBob,20\n', ',')
    const after = parseCsvTextDocument('name,total\nAlexandra,10\nBob,20\n', ',')

    expect(
      remapCsvInspectionSelection(
        at(2),
        { document: before, inspectionRows: null },
        { document: after, inspectionRows: null }
      )
    ).toEqual(at(2))
  })

  it('still clears a swapped record whose cell values moved rows', () => {
    const before = parseCsvTextDocument('name,total\nAlice,10\nBob,20\n', ',')
    const after = parseCsvTextDocument('name,total\nBob,20\nAlice,10\n', ',')

    expect(
      remapCsvInspectionSelection(
        at(1),
        { document: before, inspectionRows: null },
        { document: after, inspectionRows: null }
      )
    ).toBeNull()
  })

  it('keeps the selection when the arrival is a committed local edit', () => {
    const before = parseCsvTextDocument('name,total\nAlice,10\nBob,20\n', ',')
    const committed = parseCsvTextDocument('name,total\nAlice,11\nBob,20\n', ',')
    const after = parseCsvTextDocument('name,total\nAlice,11\nBob,20\n', ',')

    expect(
      remapCsvInspectionSelection(
        at(1),
        { document: before, inspectionRows: null },
        { document: committed, inspectionRows: null },
        new Set([committed.source])
      )
    ).toEqual(at(1))
    // An identical replacement without the commit record is a reload and clears.
    expect(
      remapCsvInspectionSelection(
        at(1),
        { document: before, inspectionRows: null },
        { document: after, inspectionRows: null }
      )
    ).toBeNull()
  })
})
