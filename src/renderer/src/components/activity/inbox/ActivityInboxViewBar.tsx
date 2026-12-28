// Above the list: the All / Messages / Chats switch and the Messages archive.
import React from 'react'
import { appStoreActions } from '@/store/actions'
import type { ActivityInboxView } from '#shared/agent-status/presentation/agents-view-thread-filters'
import { ActivityInboxArchive } from './ActivityInboxArchive'
import { ActivityInboxViewSwitch } from './ActivityInboxViewSwitch'

export function ActivityInboxViewBar({
  view,
  archiveShown,
  onArchiveOpenChange
}: {
  view: ActivityInboxView
  /** The archive stands in for the list and its toolbar. */
  archiveShown: boolean
  onArchiveOpenChange: (open: boolean) => void
}): React.JSX.Element {
  return (
    <>
      <ActivityInboxViewSwitch
        view={view}
        onChange={(next) => {
          onArchiveOpenChange(false)
          appStoreActions.setActivityInboxView(next)
        }}
        onOpenArchive={
          view === 'messages' && !archiveShown ? () => onArchiveOpenChange(true) : undefined
        }
      />
      {archiveShown ? <ActivityInboxArchive onBack={() => onArchiveOpenChange(false)} /> : null}
    </>
  )
}
