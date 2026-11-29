// Shift+F10 (or the ContextMenu key) opens a bot list row's right-click menu from the keyboard, anchored at
// the row rather than the pointer. It dispatches the `contextmenu` the row's Radix trigger already handles,
// so keyboard and pointer share one menu, its positioning and its focus return. With no pointer to show
// which row it is for, the menu opens below the row, or above it when it won't fit below; never over it.
import { flushSync } from 'react-dom'

/** Kept between the menu and the window's edge. */
const WINDOW_GAP = 8

/** Shift+F10, or the ContextMenu key, with no other modifier. Handled here so the menu opens at the
 *  row, not wherever the browser's own keyboard `contextmenu` would place it. */
export function isRowMenuKey(event: React.KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) {
    return false
  }
  return event.key === 'ContextMenu' ? !event.shiftKey : event.key === 'F10' && event.shiftKey
}

/** Where the menu's top goes: under the row while it fits there, else just above the row (while that
 *  fits), else under the row anyway, where the menu shifts to stay in the window. */
export function keyboardMenuTop(
  row: Pick<DOMRect, 'top' | 'bottom'>,
  menuHeight: number,
  windowHeight: number
): number {
  if (row.bottom + menuHeight <= windowHeight - WINDOW_GAP) {
    return row.bottom
  }
  const above = row.top - menuHeight
  return above >= WINDOW_GAP ? above : row.bottom
}

function openAt(from: Element, x: number, y: number): void {
  from.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: x,
      clientY: y
    })
  )
}

/** Opens the menu of the Radix ContextMenu trigger at or above `from`, at `anchor`'s left edge. */
export function openRowMenuFromKeyboard(from: Element, anchor: Element): void {
  const row = anchor.getBoundingClientRect()
  // Mount it under the row first, synchronously, so its height is known before it paints.
  flushSync(() => openAt(from, row.left, row.bottom))
  const menu = [
    ...from.ownerDocument.querySelectorAll<HTMLElement>(
      '[data-radix-menu-content][data-state="open"]'
    )
  ].at(-1)
  if (!menu) {
    return
  }
  const top = keyboardMenuTop(row, menu.offsetHeight, window.innerHeight)
  if (top !== row.bottom) {
    // The open menu reads its point when it next positions, which a resize asks for.
    openAt(from, row.left, top)
    window.dispatchEvent(new Event('resize'))
  }
}
