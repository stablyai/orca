// Shared keyboard rules for Bots sidebar search and Items panel search.
import type React from 'react'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

export const isPlainSearchKey = (event: React.KeyboardEvent): boolean =>
  !event.defaultPrevented &&
  !event.altKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.shiftKey &&
  !isImeOwnedKeyboardEvent(event)

export const verticalArrowDirection = (event: React.KeyboardEvent): 1 | -1 | null =>
  isPlainSearchKey(event)
    ? event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowUp'
        ? -1
        : null
    : null

/** ArrowDown moves focus from a search input to the first result; Enter opens it. */
export function handleSearchInputKeyDown(
  event: React.KeyboardEvent<HTMLInputElement>,
  { onArrowDown, onEnter }: { onArrowDown: () => boolean; onEnter: () => void }
): void {
  if (!isPlainSearchKey(event)) {
    return
  }
  if (event.key === 'ArrowDown' && onArrowDown()) {
    event.preventDefault()
  } else if (event.key === 'Enter') {
    event.preventDefault()
    onEnter()
  }
}
