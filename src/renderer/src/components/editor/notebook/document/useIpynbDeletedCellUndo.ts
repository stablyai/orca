import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { takesTyping } from '@/lib/text-input/focus/takes-typing'
import { keybindingMatchesInput } from '../../../../../../shared/keybindings/matching'
import type { DeletedIpynbCell } from './ipynb-cell-mutations'

const MAX_DELETED_CELLS = 50
const MAX_DELETED_CHARACTERS = 32 * 1024 * 1024

/** Ctrl/Cmd+Z puts back the latest deleted cell while the notebook stays open. */
export function useIpynbDeletedCellUndo(
  rootRef: RefObject<HTMLDivElement | null>,
  restoreCell: (cell: DeletedIpynbCell) => void
): (cell: DeletedIpynbCell) => void {
  const deletedCellsRef = useRef<DeletedIpynbCell[]>([])

  useEffect(() => {
    const undoLatestOnShortcut = (event: KeyboardEvent): void => {
      const { target } = event
      const root = rootRef.current
      if (
        deletedCellsRef.current.length === 0 ||
        event.defaultPrevented ||
        !(target instanceof HTMLElement) ||
        !keybindingMatchesInput('Mod+Z', event, getShortcutPlatform()) ||
        // Deleting a cell takes the focused button away, which leaves the focus on the body.
        !(target === document.body || root?.contains(target)) ||
        !root?.checkVisibility() ||
        takesTyping(target)
      ) {
        return
      }
      event.preventDefault()
      const cell = deletedCellsRef.current.pop()
      if (cell) {
        restoreCell(cell)
      }
    }
    window.addEventListener('keydown', undoLatestOnShortcut)
    return () => window.removeEventListener('keydown', undoLatestOnShortcut)
  }, [rootRef, restoreCell])

  return useCallback((cell) => {
    const cells = deletedCellsRef.current
    // Why: a slice would keep the whole notebook text it was cut from in memory.
    cells.push({ ...cell, text: structuredClone(cell.text) })
    let characters = cells.reduce((total, { text }) => total + text.length, 0)
    // The latest cell always stays, however large its outputs are.
    while (
      cells.length > 1 &&
      (cells.length > MAX_DELETED_CELLS || characters > MAX_DELETED_CHARACTERS)
    ) {
      characters -= cells.shift()?.text.length ?? 0
    }
  }, [])
}
