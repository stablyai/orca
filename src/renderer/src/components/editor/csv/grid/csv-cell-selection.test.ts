import { describe, expect, it } from 'vitest'
import { remapCsvSelectionAfterColumnMove } from './csv-cell-selection'

describe('remapCsvSelectionAfterColumnMove', () => {
  it('clears a multi-column selection instead of expanding across an intervening column', () => {
    const selection = {
      anchor: { row: 1, column: 1 },
      focus: { row: 1, column: 2 }
    }

    expect(remapCsvSelectionAfterColumnMove(selection, 2, 3)).toBeNull()
  })

  it('clears a multi-column selection when the moved column would drop a selected column', () => {
    const selection = {
      anchor: { row: 1, column: 1 },
      focus: { row: 1, column: 3 }
    }

    expect(remapCsvSelectionAfterColumnMove(selection, 3, 2)).toBeNull()
  })

  it('clears a multi-column selection when its edges keep their span but a middle column moves away', () => {
    const selection = {
      anchor: { row: 1, column: 3 },
      focus: { row: 1, column: 5 }
    }

    expect(remapCsvSelectionAfterColumnMove(selection, 5, 2)).toBeNull()
  })

  it('preserves a single-column selection and an unsplit two-column swap', () => {
    const singleColumn = remapCsvSelectionAfterColumnMove(
      { anchor: { row: 0, column: 2 }, focus: { row: 1, column: 2 } },
      2,
      3
    )
    expect(singleColumn).toEqual({
      anchor: { row: 0, column: 3 },
      focus: { row: 1, column: 3 }
    })

    const swappedTwoColumns = remapCsvSelectionAfterColumnMove(
      { anchor: { row: 1, column: 1 }, focus: { row: 1, column: 2 } },
      2,
      1
    )
    expect(swappedTwoColumns).toEqual({
      anchor: { row: 1, column: 2 },
      focus: { row: 1, column: 1 }
    })
  })
})
