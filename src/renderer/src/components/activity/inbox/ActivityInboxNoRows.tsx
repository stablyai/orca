import React from 'react'
import { ActivityInboxEmpty } from './ActivityInboxEmpty'

/** Says nothing while a source that may hold the only rows is still being read or could not be read. */
export function ActivityInboxNoRows({
  quiet,
  messagesOnly,
  hasRows,
  filtersApplied,
  unreadsOnly,
  onClearFilters,
  onShowRead
}: {
  quiet: boolean
  messagesOnly: boolean
  hasRows: boolean
  filtersApplied: boolean
  unreadsOnly: boolean
  onClearFilters: () => void
  onShowRead: () => void
}): React.JSX.Element | null {
  if (quiet) {
    return null
  }
  return (
    <ActivityInboxEmpty
      messagesOnly={messagesOnly}
      onClearFilters={hasRows && filtersApplied ? onClearFilters : undefined}
      onShowRead={unreadsOnly && hasRows ? onShowRead : undefined}
    />
  )
}
