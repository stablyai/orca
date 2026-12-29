/** Resolve no-ops in drawn order before translating a single move back to storage. */
export function reorderWithinDisplayedOrder(
  displayedOrder: readonly string[],
  activeId: string,
  overId: string,
  side: 'left' | 'right',
  storedOrder: readonly string[] = displayedOrder,
  fixedFirst = false
): string[] | null {
  const overIndex = displayedOrder.indexOf(overId)
  const oldIndex = displayedOrder.indexOf(activeId)
  const gap = overIndex + (side === 'right' ? 1 : 0)
  if (overIndex === -1 || oldIndex === -1 || gap === oldIndex || gap === oldIndex + 1) {
    return null
  }
  const nextOrder = storedOrder.filter((id) => id !== activeId)
  const index = storedIndexForDisplayedDrop(nextOrder, displayedOrder, overId, side, fixedFirst)
  nextOrder.splice(index, 0, activeId)
  return nextOrder
}

/** A pin and its drawn successor can be far apart in storage. Anchor to the resolved sibling itself. */
export function storedIndexForDisplayedDrop(
  storedOrder: readonly string[],
  displayedOrder: readonly string[],
  overId: string,
  side: 'left' | 'right',
  fixedFirst = false
): number {
  const index = storedOrder.indexOf(overId)
  if (!fixedFirst && index !== -1) {
    return index + (side === 'right' ? 1 : 0)
  }
  // Home may be stored anywhere. A missing drawn tab has no slot, so use the next listed row.
  const overIndex = displayedOrder.indexOf(overId)
  if (overIndex === -1) {
    return storedOrder.length
  }
  const listed = new Set(storedOrder)
  for (let i = overIndex + 1; i < displayedOrder.length; i++) {
    const id = displayedOrder[i]!
    if (listed.has(id)) {
      return storedOrder.indexOf(id)
    }
  }
  return storedOrder.length
}
