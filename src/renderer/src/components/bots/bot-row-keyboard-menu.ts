// Shift+F10 (or the ContextMenu key) opens a bot list row's right-click menu from the keyboard, anchored at
// the row rather than the pointer. It dispatches the `contextmenu` the row's Radix trigger already handles,
// so keyboard and pointer share one menu, its positioning and its focus return. With no pointer to show
// which row it is for, the menu opens below the row, or above it when it won't fit below; never over it,
// and never past the window's edge.
import { flushSync } from 'react-dom'

/** Kept between the menu and the window's edge. */
const WINDOW_GAP = 8
/** Radix's context menu opens this far right of its point. */
const MENU_SIDE_OFFSET = 2
const OPEN_MENUS = '[data-radix-menu-content][data-state="open"]'

type Size = { width: number; height: number }

/** Shift+F10, or the ContextMenu key, with no other modifier. Handled here so the menu opens at the
 *  row, not wherever the browser's own keyboard `contextmenu` would place it. */
export function isRowMenuKey(event: React.KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) {
    return false
  }
  return event.key === 'ContextMenu' ? !event.shiftKey : event.key === 'F10' && event.shiftKey
}

/**
 * The menu's top-left: at the row's left, pulled in so its right edge stays in the window; under the
 * row while it fits there, else just above the row (while that fits), else under the row anyway, where
 * the menu shifts to stay in the window.
 */
export function keyboardMenuPoint(
  row: Pick<DOMRect, 'left' | 'top' | 'bottom'>,
  menu: Size,
  window: Size
): { x: number; y: number } {
  const x = Math.max(
    WINDOW_GAP,
    Math.min(row.left, window.width - menu.width - WINDOW_GAP - MENU_SIDE_OFFSET)
  )
  if (row.bottom + menu.height <= window.height - WINDOW_GAP) {
    return { x, y: row.bottom }
  }
  const above = row.top - menu.height
  return { x, y: above >= WINDOW_GAP ? above : row.bottom }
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

/** Opens the menu of the Radix ContextMenu trigger at or above `from`, placed against `anchor`. */
export function openRowMenuFromKeyboard(from: Element, anchor: Element): void {
  const doc = from.ownerDocument
  const view = doc.defaultView ?? window
  const row = anchor.getBoundingClientRect()
  const before = new Set(doc.querySelectorAll(OPEN_MENUS))
  // Mount it under the row first, synchronously, so its size is known before it paints.
  flushSync(() => openAt(from, row.left, row.bottom))
  const menu = [...doc.querySelectorAll<HTMLElement>(OPEN_MENUS)].find((each) => !before.has(each))
  if (!menu) {
    return
  }
  const point = keyboardMenuPoint(
    row,
    { width: menu.offsetWidth, height: menu.offsetHeight },
    { width: view.innerWidth, height: view.innerHeight }
  )
  if (point.x !== row.left || point.y !== row.bottom) {
    // The open menu reads its new point when it next positions. Its positioner follows the visual
    // viewport's resize, which nothing else in the app listens to, so that asks it alone.
    openAt(from, point.x, point.y)
    ;(view.visualViewport ?? view).dispatchEvent(new Event('resize'))
  }
}
