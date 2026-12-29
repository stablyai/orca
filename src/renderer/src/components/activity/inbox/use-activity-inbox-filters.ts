import { useCallback, useMemo, useState } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type {
  ActivityInboxSourceFilter,
  ActivityInboxStatusFilter,
  ThreadReadFilter
} from '#shared/agent-status/presentation/agents-view-thread-filters'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { filterActivityInboxEntries } from './activity-inbox-filters'
import { orderActivityInboxEntries } from './activity-inbox-order'

export function useActivityInboxFilters(
  entries: readonly ActivityInboxEntry[],
  openedKey: string | null,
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
  const setUnreadsOnly = useCallback(
    (on: boolean) => setReadFilter(on ? 'unread' : 'all'),
    [setReadFilter]
  )
  const orderedEntries = useMemo(() => orderActivityInboxEntries(entries), [entries])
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
      if (next !== sourceFilter) {
        setSourceFilter(next)
      }
      if (!hasRows && next === 'all' && statusFilter === 'all') {
        onFocusLost?.()
      }
    },
    [hasRows, sourceFilter, statusFilter, setSourceFilter, onFocusLost]
  )
  const handleStatusFilterChange = useCallback(
    (next: ActivityInboxStatusFilter) => {
      if (next !== statusFilter) {
        setStatusFilter(next)
      }
      if (!hasRows && next === 'all' && sourceFilter === 'all') {
        onFocusLost?.()
      }
    },
    [hasRows, sourceFilter, statusFilter, setStatusFilter, onFocusLost]
  )
  const shownEntries = useMemo(
    () =>
      filterActivityInboxEntries(orderedEntries, {
        unreadsOnly,
        openedKey,
        sourceFilter,
        statusFilter,
        searchQuery
      }),
    [orderedEntries, unreadsOnly, openedKey, sourceFilter, statusFilter, searchQuery]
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
    clearFilters,
    shownEntries,
    filtersApplied
  }
}
