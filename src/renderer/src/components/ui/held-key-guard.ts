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

/** The same for the mouse: the second click of a double click must not press a destructive answer in a dialog's
 *  footer, or with `everyAnswer` any answer. For mouse down too: it would move the focus there, for the next Enter. */
export function ignoreRepeatedClick(event: MouseEvent, everyAnswer: boolean): void {
  const answer = everyAnswer
    ? 'button:not([role], [aria-haspopup])'
    : 'button[data-variant=destructive]'
  if (
    event.detail > 1 &&
    event.target instanceof Element &&
    event.target.closest(`[data-slot=dialog-footer] ${answer}`)
  ) {
    event.preventDefault()
    event.stopPropagation()
  }
}
