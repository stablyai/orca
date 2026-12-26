import { findBotHomeTab, type HomeBotLookup } from '@/lib/workspace/tabs/order/pinned-home-order'
import type { DropIndicator } from '../strip/drop-indicator'
import type { TabBarItem } from './tab-bar-item-model'

/**
 * The bot's Home wherever it sits in the order; it leaves the strip for a fixed slot at the left. A null lookup is a
 * strip no bot calls home, so its tabs are never walked.
 */
export function findPinnedHomeTabId(
  orderedItems: readonly TabBarItem[],
  homeBotFor: HomeBotLookup | null
): string | null {
  if (homeBotFor === null) {
    return null
  }
  // Why anywhere: a restored layout, a new tab or a host's snapshot can land ahead of Home before placement reorders it.
  const chats = orderedItems.flatMap((item) => (item.type === 'agent-session' ? [item.data] : []))
  const home = findBotHomeTab(chats, homeBotFor)
  return home === null
    ? null
    : (orderedItems.find((item) => item.unifiedTabId === home.id)?.id ?? null)
}

/** The strip's ids: every tab but the pinned Home. */
export function stripSortableIdsWithoutPinnedHome(
  sortableIds: string[],
  pinnedHomeId: string | null
): string[] {
  return pinnedHomeId === null ? sortableIds : sortableIds.filter((id) => id !== pinnedHomeId)
}

/** "Insert after the pinned Home" marks Home's right edge: the first strip tab can be scrolled away or unmounted. */
export function pinnedHomeDropIndicators(
  indicators: Map<string, DropIndicator>,
  pinnedHomeId: string | null,
  firstStripId: string | undefined
): Map<string, DropIndicator> {
  if (pinnedHomeId === null || firstStripId === undefined) {
    return indicators
  }
  if (indicators.get(firstStripId) !== 'left') {
    return indicators
  }
  const moved = new Map(indicators)
  moved.delete(firstStripId)
  moved.set(pinnedHomeId, 'right')
  return moved
}
