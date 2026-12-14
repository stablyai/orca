import type { PointerEvent } from 'react'

type SecondaryMenuPointerEvent = Pick<
  PointerEvent,
  'button' | 'ctrlKey' | 'preventDefault' | 'stopPropagation'
>

export function preventSecondaryMenuSelection(event: SecondaryMenuPointerEvent): void {
  const isMac = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
  if (event.button === 2 || (isMac && event.ctrlKey)) {
    event.preventDefault()
    event.stopPropagation()
  }
}
