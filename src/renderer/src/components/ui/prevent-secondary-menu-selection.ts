import type { PointerEvent } from 'react'

export function preventSecondaryMenuSelection(event: PointerEvent): void {
  const isMac = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
  if (event.button === 2 || (isMac && event.ctrlKey)) {
    event.preventDefault()
    event.stopPropagation()
  }
}
