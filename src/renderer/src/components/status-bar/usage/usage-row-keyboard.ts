import type { KeyboardEvent } from 'react'

const ACTION_SELECTOR = {
  refresh: '[data-usage-row-refresh]:not(:disabled)',
  reset: '[data-usage-row-reset]:not(:disabled)'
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

const ROW_NAVIGATION_KEYS = new Set(['ArrowDown', 'PageDown', 'ArrowUp', 'PageUp', 'Home', 'End'])

/** Arrow keys on a focused action would be ignored by Radix's roving focus, so move between rows here. */
function moveRowFocus(event: KeyboardEvent<HTMLElement>): boolean {
  if (!ROW_NAVIGATION_KEYS.has(event.key)) {
    return false
  }
  const row =
    event.target instanceof Element ? event.target.closest<HTMLElement>('[role="menuitem"]') : null
  if (!row || event.target === row) {
    return false
  }
  const menu = row.closest<HTMLElement>(
    '[data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"]'
  )
  const items = Array.from(
    menu?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([data-disabled])') ?? []
  )
  const current = items.indexOf(row)
  if (current === -1 || items.length === 0) {
    return false
  }
  const target =
    event.key === 'Home' || event.key === 'PageUp'
      ? items[0]
      : event.key === 'End' || event.key === 'PageDown'
        ? items.at(-1)
        : items[current + (event.key === 'ArrowUp' ? -1 : 1)]
  if (!target || target === row) {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  target.focus()
  return true
}

/** R/U focus the focused row's refresh/reset button so Enter/Space activates it without selecting the row. */
export function onUsageRowKeyDown(event: KeyboardEvent<HTMLElement>): void {
  if (focusAction(event, 'refresh')) {
    return
  }
  if (focusAction(event, 'reset')) {
    return
  }
  moveRowFocus(event)
}
