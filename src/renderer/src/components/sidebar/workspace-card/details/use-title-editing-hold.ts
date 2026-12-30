import { useCallback, useRef, useState } from 'react'

/** Keeps a hover card open while its title is being renamed; a close asked for meanwhile follows the rename. */
export function useTitleEditingHold(
  onOpenChange: (open: boolean) => void,
  onEditingChange?: (editing: boolean) => void
) {
  const [editing, setEditing] = useState(false)
  const pendingCloseRef = useRef(false)
  return {
    editing,
    onEditingChange: useCallback(
      (next: boolean): void => {
        setEditing(next)
        onEditingChange?.(next)
        if (!next && pendingCloseRef.current) {
          pendingCloseRef.current = false
          onOpenChange(false)
        }
      },
      [onOpenChange, onEditingChange]
    ),
    onOpenChange: useCallback(
      (next: boolean): void => {
        if (!next && editing) {
          pendingCloseRef.current = true
          return
        }
        pendingCloseRef.current = false
        onOpenChange(next)
      },
      [onOpenChange, editing]
    )
  }
}
