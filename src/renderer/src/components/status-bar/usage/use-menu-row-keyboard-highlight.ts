import React from 'react'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'

/**
 * Whether the menu item that contains `ref` is highlighted by keyboard or assistive tech.
 * Why: a menu item holds focus while highlighted, so the row's own focus drives keyboard-only reveals.
 */
export function useMenuRowKeyboardHighlight(
  ref: React.RefObject<HTMLElement | null>,
  // Keep this stable (module scope): it is read when the row gains focus.
  shouldReveal?: (anchor: HTMLElement) => boolean
): { highlighted: boolean; clear: () => void; item: HTMLElement | null; menu: HTMLElement | null } {
  const [highlighted, setHighlighted] = React.useState(false)
  const [item, setItem] = React.useState<HTMLElement | null>(null)
  React.useEffect(() => {
    const anchor = ref.current
    const row = anchor?.closest<HTMLElement>('[role="menuitem"]') ?? null
    setItem(row)
    if (!anchor || !row) {
      return
    }
    const onFocus = (): void =>
      setHighlighted(isKeyboardOrVirtualFocus() && (shouldReveal?.(anchor) ?? true))
    const onBlur = (): void => setHighlighted(false)
    if (document.activeElement === row) {
      onFocus()
    }
    row.addEventListener('focus', onFocus)
    row.addEventListener('blur', onBlur)
    return () => {
      row.removeEventListener('focus', onFocus)
      row.removeEventListener('blur', onBlur)
    }
  }, [ref, shouldReveal])

  const clear = React.useCallback(() => setHighlighted(false), [])
  return { highlighted, clear, item, menu: item?.closest<HTMLElement>('[role="menu"]') ?? null }
}
