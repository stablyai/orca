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
