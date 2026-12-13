import type * as React from 'react'

/**
 * Cancels Radix's hover focus moves when they would take focus from a surface this item owns: the
 * menu is closing (items stay mounted during the dismissal animation), or the item is the trigger
 * of a popup that is open.
 */
export function keepItemFromStealingFocus(
  handler: React.PointerEventHandler<HTMLDivElement> | undefined
): React.PointerEventHandler<HTMLDivElement> {
  return (event) => {
    handler?.(event)
    const item = event.currentTarget
    if (
      item.matches('[aria-haspopup][aria-expanded="true"]') ||
      item.closest('[role="menu"]')?.getAttribute('data-state') === 'closed'
    ) {
      event.preventDefault()
    }
  }
}
