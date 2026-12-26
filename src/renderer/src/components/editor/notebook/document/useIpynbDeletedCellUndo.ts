import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { takesTyping } from '@/lib/text-input/focus/takes-typing'
import { keybindingMatchesInput } from '#shared/keybindings/matching'
import type { ParsedIpynb } from '@/lib/editor/notebook/ipynb-parse'
import type { DeletedIpynbCell } from './ipynb-cell-mutations'

const MAX_DELETED_CELLS = 50
const MAX_DELETED_CHARACTERS = 32 * 1024 * 1024

/** Ctrl/Cmd+Z in the notebook puts back the latest deleted cell while the notebook stays open. */
export function useIpynbDeletedCellUndo({
  rootRef,
  deletedCellsRef,
  notebook,
  restoreCell
}: {
  rootRef: RefObject<HTMLDivElement | null>
  deletedCellsRef: RefObject<DeletedIpynbCell[]>
  notebook: ParsedIpynb | null
  restoreCell: (cell: DeletedIpynbCell) => void
}): (cell: DeletedIpynbCell) => void {
  const focusBeforeDeleteRef = useRef<Element | null>(null)
  useLayoutEffect(() => {
    const focused = focusBeforeDeleteRef.current
    focusBeforeDeleteRef.current = null
    // Keeps Ctrl/Cmd+Z in this notebook once the pressed button is gone with its cell.
    if (focused && !focused.isConnected && document.activeElement === document.body) {
      rootRef.current?.focus({ preventScroll: true })
    }
  }, [rootRef, notebook])

  useEffect(() => {
    const undoLatestOnShortcut = (event: KeyboardEvent): void => {
      const { target } = event
      if (
        deletedCellsRef.current.length === 0 ||
        event.defaultPrevented ||
        !(target instanceof HTMLElement) ||
        !rootRef.current?.contains(target) ||
        !keybindingMatchesInput('Mod+Z', event, getShortcutPlatform()) ||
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
  }, [rootRef, deletedCellsRef, restoreCell])

  return useCallback(
    (cell) => {
      focusBeforeDeleteRef.current = document.activeElement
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
    },
    [deletedCellsRef]
  )
}
