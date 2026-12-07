import React from 'react'
import { isKeyboardFocusMarked } from '@/lib/keyboard/keyboard-input-modality'

/**
 * Whether the menu item that contains `ref` is highlighted by keyboard or assistive tech.
 * Why: a menu item holds focus while highlighted, so the row's own focus drives keyboard-only reveals.
 * `revision` (e.g. the label text) and the anchor's size re-check `shouldReveal` while the row stays
 * focused; Escape (`clear`) holds the reveal closed until focus leaves the row.
 */
export function useMenuRowKeyboardHighlight(
  ref: React.RefObject<HTMLElement | null>,
  // Keep this stable (module scope): it is read when the row gains focus or changes.
  shouldReveal?: (anchor: HTMLElement) => boolean,
  revision?: unknown
): { highlighted: boolean; clear: () => void; item: HTMLElement | null; menu: HTMLElement | null } {
  const [highlighted, setHighlighted] = React.useState(false)
  const [item, setItem] = React.useState<HTMLElement | null>(null)
  const dismissedRef = React.useRef(false)
  const evaluateRef = React.useRef<() => void>(() => {})

  React.useEffect(() => {
    const anchor = ref.current
    const row = anchor?.closest<HTMLElement>('[role="menuitem"]') ?? null
    setItem(row)
    if (!anchor || !row) {
      return
    }
    const evaluate = (): void =>
      setHighlighted(
        document.activeElement === row &&
          !dismissedRef.current &&
          // Why the marker: a menu focuses the hovered row by script, and modality stays
          // "keyboard" after any key; the marker clears on the mouse move that caused it.
          isKeyboardFocusMarked() &&
          (shouldReveal?.(anchor) ?? true)
      )
    evaluateRef.current = evaluate
    // Why focusin: the modality tracker classifies focus in window-capture focusin, which runs
    // after a target 'focus' listener but before this one, so virtual focus is already known.
    const onFocusIn = (event: FocusEvent): void => {
      if (event.target === row) {
        dismissedRef.current = false
      }
      evaluate()
    }
    const onFocusOut = (): void => setHighlighted(false)
    evaluate()
    row.addEventListener('focusin', onFocusIn)
    row.addEventListener('focusout', onFocusOut)
    // Why: a narrower menu can cut off a label that fit when the row gained focus. Only a
    // size-dependent reveal needs it; an unconditional one (the note) does not.
    const resize = shouldReveal
      ? new ResizeObserver(() => {
          if (document.activeElement === row) {
            evaluate()
          }
        })
      : null
    resize?.observe(anchor)
    return () => {
      evaluateRef.current = () => {}
      row.removeEventListener('focusin', onFocusIn)
      row.removeEventListener('focusout', onFocusOut)
      resize?.disconnect()
    }
  }, [ref, shouldReveal])

  // Why: a status that changes under a focused row must open (or drop) its reveal without a refocus.
  const revisionRef = React.useRef(revision)
  React.useEffect(() => {
    if (revisionRef.current !== revision) {
      revisionRef.current = revision
      evaluateRef.current()
    }
  }, [revision])

  const clear = React.useCallback(() => {
    dismissedRef.current = true
    setHighlighted(false)
  }, [])
  return { highlighted, clear, item, menu: item?.closest<HTMLElement>('[role="menu"]') ?? null }
}
