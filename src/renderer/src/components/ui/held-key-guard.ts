import type { KeyboardEventHandler } from 'react'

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
