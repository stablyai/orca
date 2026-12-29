import React from 'react'
import { ActivityInboxEmpty } from './ActivityInboxEmpty'

/** Says nothing while a source that may hold the only rows is still being read or could not be read. */
export function ActivityInboxNoRows({
  quiet,
  messagesOnly,
  hasRows,
  filtersApplied,
  sourcesHideAll,
  unreadsOnly,
  onClearFilters,
  onShowHidden,
  onShowRead
}: {
  quiet: boolean
  messagesOnly: boolean
  hasRows: boolean
  filtersApplied: boolean
  sourcesHideAll: boolean
  unreadsOnly: boolean
  onClearFilters: () => void
  onShowHidden: () => void
  onShowRead: () => void
}): React.JSX.Element | null {
  if (quiet) {
    return null
  }
  return (
    <ActivityInboxEmpty
      messagesOnly={messagesOnly}
      onClearFilters={hasRows && filtersApplied ? onClearFilters : undefined}
      onShowHidden={hasRows && !filtersApplied && sourcesHideAll ? onShowHidden : undefined}
      onShowRead={unreadsOnly && hasRows ? onShowRead : undefined}
    />
  )
}
