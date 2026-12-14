import type { MouseEvent, PointerEvent } from 'react'

function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
}

export function preventSecondaryMenuSelection(event: PointerEvent): void {
  if (event.button === 2 || (isMacPlatform() && event.ctrlKey)) {
    event.preventDefault()
    event.stopPropagation()
  }
}

/** macOS Ctrl-click is the native secondary click; the context menu handles it, not the row action. */
export function isMacSecondaryClick(
  event: Pick<MouseEvent, 'button' | 'ctrlKey' | 'metaKey'>,
  isMac = isMacPlatform()
): boolean {
  return event.button !== 0 || (isMac && event.ctrlKey && !event.metaKey)
}
