import { useCallback, useEffect, useMemo, useState } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type {
  ActivityInboxSourceFilter,
  ActivityInboxStatusFilter,
  ThreadReadFilter
} from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { filterActivityInboxEntries } from './activity-inbox-filters'
import {
  NO_ACTIVITY_INBOX_RANKS,
  orderActivityInboxEntries,
  sameActivityInboxRanks,
  type ActivityInboxRanks
} from './activity-inbox-order'

const NO_KEYS: ReadonlySet<string> = new Set()

export function useActivityInboxFilters(
  entries: readonly ActivityInboxEntry[],
  readFilter: ThreadReadFilter,
  setReadFilter: (filter: ThreadReadFilter) => void,
  onFocusLost?: () => void
) {
  const hasRows = entries.length > 0
  const unreadsOnly = readFilter === 'unread'
  // Kept in the store, like Unreads: the inbox unmounts whenever Activity closes, and reopening it keeps the filters.
  const sourceFilter = useAppStoreKey('activityInboxSourceFilter')
  const setSourceFilter = appStoreActions.setActivityInboxSourceFilter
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
  // Unread above read, each row keeping its group for the visit: reading one never moves it (see the order).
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
  // On every entry, filtered or not, so a filter or search never drops a row's group.
  const ordering = useMemo(
    () => orderActivityInboxEntries(committedRanks, entries),
    [committedRanks, entries]
  )
  useEffect(() => {
    // Only a change commits: committing equal ranks would render again for nothing.
    if (!sameActivityInboxRanks(committedRanks, ordering.ranks)) {
      setCommittedRanks(ordering.ranks)
    }
  }, [committedRanks, ordering.ranks])
  const orderedEntries = ordering.ordered
  // Unreads is a filter too: clearing leaves nothing hiding rows, skipping redundant writes when already default.
  const clearFilters = useCallback(() => {
    if (sourceFilter !== 'all') {
      setSourceFilter('all')
    }
    if (statusFilter !== 'all') {
      setStatusFilter('all')
    }
    setSearchQuery('')
    if (unreadsOnly) {
      setUnreadsOnly(false)
    }
    onFocusLost?.()
  }, [
    sourceFilter,
    statusFilter,
    unreadsOnly,
    setSourceFilter,
    setStatusFilter,
    setUnreadsOnly,
    onFocusLost
  ])
  const handleSourceFilterChange = useCallback(
    (next: ActivityInboxSourceFilter) => {
      setSourceFilter(next)
      if (!hasRows && next === 'all' && statusFilter === 'all') {
        onFocusLost?.()
      }
    },
    [hasRows, statusFilter, setSourceFilter, onFocusLost]
  )
  const handleStatusFilterChange = useCallback(
    (next: ActivityInboxStatusFilter) => {
      setStatusFilter(next)
      if (!hasRows && next === 'all' && sourceFilter === 'all') {
        onFocusLost?.()
      }
    },
    [hasRows, sourceFilter, setStatusFilter, onFocusLost]
  )
  const shownEntries = useMemo(
    () =>
      filterActivityInboxEntries(orderedEntries, {
        unreadsOnly,
        keptWhileUnreadsOnly,
        sourceFilter,
        statusFilter,
        searchQuery
      }),
    [orderedEntries, unreadsOnly, keptWhileUnreadsOnly, sourceFilter, statusFilter, searchQuery]
  )
  const filtersApplied =
    sourceFilter !== 'all' || statusFilter !== 'all' || searchQuery.trim().length > 0

  return {
    unreadsOnly,
    setUnreadsOnly,
    sourceFilter,
    setSourceFilter: handleSourceFilterChange,
    statusFilter,
    setStatusFilter: handleStatusFilterChange,
    searchQuery,
    setSearchQuery,
    keptWhileUnreadsOnly,
    keepListed,
    clearFilters,
    shownEntries,
    filtersApplied
  }
}
