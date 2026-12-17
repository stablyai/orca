import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

/** Unpinned tabs on the requested side or both sides, in the order the strip displays them. */
export function directionalCloseIds(
  displayedOrder: readonly string[],
  groupTabs: readonly Pick<Tab, 'id' | 'isPinned'>[],
  itemId: string,
  direction: 'left' | 'right' | 'others'
): string[] {
  const index = displayedOrder.indexOf(itemId)
  if (index === -1) {
    return []
  }
  const closableIds = new Set(groupTabs.filter((tab) => !tab.isPinned).map((tab) => tab.id))
  return displayedOrder.filter((id, position) => {
    if (id === itemId || !closableIds.has(id)) {
      return false
    }
    return direction === 'others' || (direction === 'left' ? position < index : position > index)
  })
}
