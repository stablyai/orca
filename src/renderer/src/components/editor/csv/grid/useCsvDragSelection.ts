import { useEffect, useRef, type PointerEvent } from 'react'
import type { CsvCellPosition } from './csv-cell-selection'
import type { CsvGridInteraction } from './csv-grid-interaction'

function csvCellAtPointer(event: PointerEvent): CsvCellPosition | null {
  if (!(event.target instanceof Element) || event.target.closest('a,textarea,[role="separator"]')) {
    return null
  }
  const cell = event.target.closest('[data-csv-row]')
  if (!cell) {
    return null
  }
  const row = Number(cell.getAttribute('data-csv-row'))
  const column = Number(cell.getAttribute('data-csv-column'))
  return Number.isInteger(row) && Number.isInteger(column) ? { row, column } : null
}

/** Selects the cell under the pointer, and a range while the button is held. */
export function useCsvDragSelection(
  interaction: CsvGridInteraction | undefined,
  focusGrid: () => void
) {
  const dragging = useRef(false)
  useEffect(() => {
    const finish = (): void => {
      dragging.current = false
    }
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    window.addEventListener('blur', finish)
    return () => {
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      window.removeEventListener('blur', finish)
    }
  }, [])
  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    const cell = csvCellAtPointer(event)
    if (!interaction || !cell || event.button !== 0) {
      return
    }
    event.preventDefault()
    if (interaction.select(cell.row, cell.column, event.shiftKey)) {
      dragging.current = true
      focusGrid()
    }
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const cell = csvCellAtPointer(event)
    if (interaction && dragging.current && cell) {
      interaction.select(cell.row, cell.column, true)
    }
  }
  return { onPointerDown, onPointerMove }
}
