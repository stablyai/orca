import type * as React from 'react'

/** Non-submenu popup triggers inside a menu; Radix subtriggers manage their own hover intent. */
export const OPEN_NESTED_POPUP_TRIGGER_SELECTOR =
  '[aria-haspopup][aria-expanded="true"]:not([data-slot="dropdown-menu-sub-trigger"], [data-slot="context-menu-sub-trigger"])'

/**
 * Cancels Radix's hover focus moves when they would take focus from a surface the menu owns: the
 * menu is closing (items stay mounted during the dismissal animation), or the menu holds an open
 * nested popup (so moving across this trigger or sibling rows cannot dismiss it).
 */
export function keepItemFromStealingFocus(
  handler: React.PointerEventHandler<HTMLDivElement> | undefined
): React.PointerEventHandler<HTMLDivElement> {
  return (event) => {
    handler?.(event)
    const item = event.currentTarget
    const menu = item.closest('[role="menu"]')
    if (
      menu?.getAttribute('data-state') === 'closed' ||
      item.matches(OPEN_NESTED_POPUP_TRIGGER_SELECTOR) ||
      (menu !== null && menu.querySelector(OPEN_NESTED_POPUP_TRIGGER_SELECTOR) !== null)
    ) {
      event.preventDefault()
    }
  }
}
