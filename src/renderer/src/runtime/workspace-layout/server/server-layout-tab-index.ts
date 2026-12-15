import type { PublishedTab } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'

const positions = new WeakMap<readonly PublishedTab[], Map<string, number>>()

/** Immutable frames can repeat a tab in several groups. Keep the first match. */
export function frameTabIndex(tabs: readonly PublishedTab[], id: string): number {
  let index = positions.get(tabs)
  if (!index) {
    index = new Map()
    for (const [position, tab] of tabs.entries()) {
      if (!index.has(tab.id)) {
        index.set(tab.id, position)
      }
    }
    positions.set(tabs, index)
  }
  return index.get(id) ?? -1
}
