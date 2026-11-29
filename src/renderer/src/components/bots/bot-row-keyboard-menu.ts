// Shift+F10 (or the ContextMenu key) opens a bot list row's right-click menu from the keyboard, anchored at the row rather than the
// pointer. It dispatches the `contextmenu` the row's Radix trigger already handles, so keyboard and pointer
// share one menu, its positioning and its focus return.

/** Shift+F10, or the ContextMenu key, with no other modifier. Handled here so the menu opens at the
 *  row, not wherever the browser's own keyboard `contextmenu` would place it. */
export function isRowMenuKey(event: React.KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) {
    return false
  }
  return event.key === 'ContextMenu' ? !event.shiftKey : event.key === 'F10' && event.shiftKey
}

/** Opens the menu of the Radix ContextMenu trigger at or above `from`, at `anchor`'s bottom-left. */
export function openRowMenuFromKeyboard(from: Element, anchor: Element): void {
  const { left, bottom } = anchor.getBoundingClientRect()
  from.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: left,
      clientY: bottom
    })
  )
}
