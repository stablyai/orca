import { useMemo } from 'react'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import {
  filterActivityInboxEntries,
  type ActivityInboxStatusFilter
} from './activity-inbox-filters'
import { useBotItemLeftNeedsYou } from './use-bot-item-left-needs-you'

const NO_KEYS: ReadonlySet<string> = new Set()

/** The rows the inbox shows, after its Unreads, status and search filters. */
export function useActivityInboxShownEntries({
  orderedEntries,
  openedKey,
  popoverItemKey,
  unreadsOnly,
  keptWhileUnreadsOnly,
  statusFilter,
  searchQuery
}: {
  orderedEntries: readonly ActivityInboxEntry[]
  openedKey: string | null
  popoverItemKey: string | null
  unreadsOnly: boolean
  keptWhileUnreadsOnly: ReadonlySet<string>
  statusFilter: ActivityInboxStatusFilter
  searchQuery: string
}): ActivityInboxEntry[] {
  // A kept opened item leaves "Needs attention" only once a live host's fresh read confirms it left Needs you;
  // it stays while its popover is open (the open row anchors that popover).
  const keptOpenedItem = useMemo(() => {
    if (openedKey === null) {
      return undefined
    }
    const entry = orderedEntries.find((candidate) => candidate.key === openedKey)
    return entry?.kind === 'item' && entry.gone === true ? entry : undefined
  }, [orderedEntries, openedKey])
  const leftNeedsYou = useBotItemLeftNeedsYou(keptOpenedItem?.bot ?? null, keptOpenedItem?.item.uid)
  const leftNeedsYouItemKeys = useMemo(
    () =>
      keptOpenedItem && leftNeedsYou && popoverItemKey !== keptOpenedItem.key
        ? new Set([keptOpenedItem.key])
        : NO_KEYS,
    [keptOpenedItem, leftNeedsYou, popoverItemKey]
  )
  return useMemo(
    () =>
      filterActivityInboxEntries(orderedEntries, {
        unreadsOnly,
        keptWhileUnreadsOnly,
        statusFilter,
        searchQuery,
        leftNeedsYouItemKeys
      }),
    [
      orderedEntries,
      unreadsOnly,
      keptWhileUnreadsOnly,
      statusFilter,
      searchQuery,
      leftNeedsYouItemKeys
    ]
  )
}
