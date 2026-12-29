import React from 'react'
import type { ActivityInboxView } from '#shared/agent-status/presentation/agents-view-thread-filters'
import type { OwnerMessageHost } from '@/lib/owner-messages/owner-message-hosts'
import { appStoreActions } from '@/store/actions'
import { ActivityInboxArchive } from './ActivityInboxArchive'
import {
  ActivityInboxMessagesOmitted,
  ActivityInboxMessagesReadFailed
} from './ActivityInboxMessagesReadFailed'
import { ActivityInboxViewSwitch } from './ActivityInboxViewSwitch'

export function ActivityInboxViewHeader({
  view,
  messageReadFailures,
  messagesUnknown,
  messagesOmitted,
  archiveShown,
  onArchiveOpenChange
}: {
  view: ActivityInboxView
  messageReadFailures: readonly OwnerMessageHost[]
  messagesUnknown: boolean
  messagesOmitted: number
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
      {messagesUnknown && !archiveShown ? (
        <ActivityInboxMessagesReadFailed hosts={messageReadFailures} />
      ) : null}
      {messagesOmitted > 0 && !archiveShown ? (
        <ActivityInboxMessagesOmitted count={messagesOmitted} />
      ) : null}
    </>
  )
}
