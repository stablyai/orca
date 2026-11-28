import type { FocusEvent } from 'react'

/** Keeps a tooltip closed when the compact shell (not the user) moved focus to its trigger. */
export function skipTooltipOnShellFocus(event: FocusEvent<HTMLElement>): void {
  if (event.currentTarget.hasAttribute('data-settings-shell-focus')) {
    event.preventDefault()
  }
}
