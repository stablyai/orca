// Which rows the inbox shows and in what order: Unreads, status and search filters, newest first (unread above read
// under Unreads), and the state groups of Show all chats, each in that same order.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ThreadReadFilter } from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { filterActivityInboxEntries } from './activity-inbox-filters'
import { groupActivityInboxEntries, type ActivityInboxGroup } from './activity-inbox-groups'
import {
  NO_ACTIVITY_INBOX_RANKS,
  orderActivityInboxEntries,
  sameActivityInboxRanks,
  type ActivityInboxRanks
} from './activity-inbox-order'

const NO_KEYS: ReadonlySet<string> = new Set()

export function useActivityInboxView({
  entries,
  readFilter,
  setReadFilter,
  showAllChats,
  setOpened
}: {
  entries: readonly ActivityInboxEntry[]
  readFilter: ThreadReadFilter
  setReadFilter: (filter: ThreadReadFilter) => void
  showAllChats: boolean
  setOpened: (entry: ActivityInboxEntry | null) => void
}) {
  const t = useTranslate()
  const unreadsOnly = readFilter === 'unread'
  // Kept in the store, like Unreads: the inbox unmounts whenever Activity closes, and reopening it keeps the filter.
  const statusFilter = useAppStoreKey('activityInboxStatusFilter')
  const setStatusFilter = appStoreActions.setActivityInboxStatusFilter
  const [searchQuery, setSearchQuery] = useState('')
  // Rows opened while Unreads is on stay, drawn read, until you flip it or leave Activity: none jumps away mid-read.
  const [keptWhileUnreadsOnly, setKeptWhileUnreadsOnly] = useState<ReadonlySet<string>>(NO_KEYS)
  const keepListed = useCallback(
    (keys: readonly string[]) => {
      if (!unreadsOnly || keys.length === 0) {
        return
      }
      setKeptWhileUnreadsOnly((previous) => new Set([...previous, ...keys]))
    },
    [unreadsOnly]
  )
  // Newest first, and under Unreads unread above read, each row keeping its group for the visit (see the order).
  // The groups are React state, moved on only once a render commits, so a render React discards changes none.
  const [committedRanks, setCommittedRanks] = useState<ActivityInboxRanks>(NO_ACTIVITY_INBOX_RANKS)
  const setUnreadsOnly = useCallback(
    (on: boolean) => {
      setKeptWhileUnreadsOnly(NO_KEYS)
      // Flipping the view regroups, as kept rows reset with it.
      setCommittedRanks(NO_ACTIVITY_INBOX_RANKS)
      setReadFilter(on ? 'unread' : 'all')
    },
    [setReadFilter]
  )
  const setShowAllChats = useCallback(
    (on: boolean) => {
      // Regroups like Unreads, and drops the kept row: one only this view listed must not outlast it.
      setKeptWhileUnreadsOnly(NO_KEYS)
      setCommittedRanks(NO_ACTIVITY_INBOX_RANKS)
      setOpened(null)
      appStoreActions.setActivityInboxShowAllChats(on)
    },
    [setOpened]
  )
  // On every entry, filtered or not, so a filter or search never drops a row's group.
  const ordering = useMemo(
    () => orderActivityInboxEntries(committedRanks, entries, unreadsOnly),
    [committedRanks, entries, unreadsOnly]
  )
  useEffect(() => {
    // Only a change commits: committing equal ranks would render again for nothing.
    if (!sameActivityInboxRanks(committedRanks, ordering.ranks)) {
      setCommittedRanks(ordering.ranks)
    }
  }, [committedRanks, ordering.ranks])
  const orderedEntries = ordering.ordered
  // Unreads is a filter too: clearing leaves nothing hiding rows.
  const clearFilters = useCallback(() => {
    setStatusFilter('all')
    setSearchQuery('')
    setUnreadsOnly(false)
  }, [setStatusFilter, setUnreadsOnly])
  const filteredEntries = useMemo(
    () =>
      filterActivityInboxEntries(orderedEntries, {
        unreadsOnly,
        keptWhileUnreadsOnly,
        statusFilter,
        searchQuery
      }),
    [orderedEntries, unreadsOnly, keptWhileUnreadsOnly, statusFilter, searchQuery]
  )
  const groups = useMemo(
    () => (showAllChats ? groupActivityInboxEntries(filteredEntries, t) : null),
    [showAllChats, filteredEntries, t]
  )
  // Grouping moves rows: keys and range picks follow the order drawn, and skip the headings.
  const shownEntries = useMemo(
    () => (groups ? groups.flatMap((group) => group.entries) : filteredEntries),
    [groups, filteredEntries]
  )
  const listRows = useMemo<readonly (ActivityInboxEntry | ActivityInboxGroup)[]>(
    () => (groups ? groups.flatMap((group) => [group, ...group.entries]) : shownEntries),
    [groups, shownEntries]
  )

  return {
    unreadsOnly,
    setUnreadsOnly,
    keptWhileUnreadsOnly,
    keepListed,
    statusFilter,
    setStatusFilter,
    searchQuery,
    setSearchQuery,
    clearFilters,
    setShowAllChats,
    /** The entries drawn, in the order drawn. */
    shownEntries,
    /** The same with the state headings between them. */
    listRows
  }
}
