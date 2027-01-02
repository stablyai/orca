import type { KeyboardEventHandler, MouseEvent } from 'react'

/** For destructive or self-focusing controls: a key still held from opening or leaving a dialog or menu must not answer the next one. */
export function ignoreHeldKey<T>(
  handler: KeyboardEventHandler<T> | undefined
): KeyboardEventHandler<T> {
  return (event) => {
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault()
    }
    handler?.(event)
  }
}

/** The same for the mouse: the second click of a double click must not press an answer in a dialog's footer. */
export function ignoreRepeatedClick(event: MouseEvent): void {
  if (
    event.detail > 1 &&
    event.target instanceof Element &&
    event.target.closest('[data-slot=dialog-footer] button:not([role], [aria-haspopup])')
  ) {
    event.preventDefault()
    event.stopPropagation()
  }
}
