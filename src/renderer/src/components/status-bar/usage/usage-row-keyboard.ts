import type { KeyboardEvent } from 'react'

const ACTION_SELECTOR = {
  refresh: '[data-usage-row-refresh]',
  reset: '[data-usage-row-reset]'
} as const
const ACTION_KEY = { refresh: 'r', reset: 'u' } as const

function focusAction(
  event: KeyboardEvent<HTMLElement>,
  action: keyof typeof ACTION_SELECTOR
): boolean {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
    return false
  }
  if (event.key.toLowerCase() !== ACTION_KEY[action]) {
    return false
  }
  const row =
    event.target instanceof Element ? event.target.closest<HTMLElement>('[role="menuitem"]') : null
  const target = row?.querySelector<HTMLElement>(ACTION_SELECTOR[action])
  if (!target) {
    return false
  }
  event.preventDefault()
  // Why stop: the menu's typeahead would otherwise jump to a provider whose name matches the key.
  event.stopPropagation()
  target.focus()
  return true
}

/** R/U focus the focused row's refresh/reset button so Enter/Space activates it without selecting the row. */
export function onUsageRowKeyDown(event: KeyboardEvent<HTMLElement>): void {
  if (focusAction(event, 'refresh')) {
    return
  }
  focusAction(event, 'reset')
}
