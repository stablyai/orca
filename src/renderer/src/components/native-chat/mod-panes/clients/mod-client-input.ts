import type { KeyboardEvent, PointerEvent } from 'react'

const KEY_NAMES: Record<string, string> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Enter: 'return',
  Backspace: 'backspace',
  Delete: 'delete',
  Home: 'home',
  End: 'end',
  PageUp: 'pageup',
  PageDown: 'pagedown'
}

/** A key as a mini-app reads it; null for one that stays Orca's (Tab, Escape, app shortcuts). */
export function modClientKey(event: KeyboardEvent): Record<string, unknown> | null {
  if (event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) {
    return null
  }
  const key = KEY_NAMES[event.key] ?? ([...event.key].length === 1 ? event.key : null)
  return key === null ? null : { key, ctrl: false, shift: event.shiftKey, meta: false }
}

export function modClientCell(element: Element): { width: number; height: number } {
  const style = getComputedStyle(element)
  return {
    width: Number.parseFloat(style.getPropertyValue('--mod-pane-cell-width')) || 8,
    height: Number.parseFloat(style.getPropertyValue('--mod-pane-cell-height')) || 16
  }
}

const POINTER_TYPES: Record<string, string> = {
  pointerdown: 'down',
  pointermove: 'move',
  pointerup: 'up',
  pointerenter: 'enter',
  pointerleave: 'leave'
}

function buttonOf({ button, buttons }: PointerEvent): 'left' | 'middle' | 'right' | null {
  if (button === 0 || (button < 0 && (buttons & 1) !== 0)) {
    return 'left'
  }
  if (button === 1 || (button < 0 && (buttons & 4) !== 0)) {
    return 'middle'
  }
  return button === 2 || (button < 0 && (buttons & 2) !== 0) ? 'right' : null
}

/** Where the pointer is, in the region's cells. */
export function modClientPointer(event: PointerEvent<HTMLElement>): Record<string, unknown> {
  const region = event.currentTarget
  const { left, top } = region.getBoundingClientRect()
  const cell = modClientCell(region)
  const x = (event.clientX - left - region.clientLeft) / cell.width
  const y = (event.clientY - top - region.clientTop) / cell.height
  const button = buttonOf(event)
  return {
    type: POINTER_TYPES[event.type] ?? 'move',
    x: Math.floor(x),
    y: Math.floor(y),
    fine: { x, y },
    ...(button === null ? {} : { button }),
    ...(event.shiftKey ? { shift: true } : {}),
    ...(event.altKey ? { alt: true } : {}),
    ...(event.ctrlKey ? { ctrl: true } : {})
  }
}
