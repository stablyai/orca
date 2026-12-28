// Above the list: the All / Messages / Chats switch, the Messages archive, and a failed read of the messages.
import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import type { ActivityInboxView } from '#shared/agent-status/presentation/agents-view-thread-filters'
import { retryOwnerMessages, useOwnerMessagesReadFailed } from './owner-messages'
import { ActivityInboxArchive } from './ActivityInboxArchive'
import { ActivityInboxReadFailed } from './ActivityInboxReadFailed'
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
  const t = useTranslate()
  const readFailed = useOwnerMessagesReadFailed()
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
      {readFailed && !archiveShown && view !== 'chats' ? (
        <ActivityInboxReadFailed
          text={t('activityInbox.messagesReadFailed', "Couldn't read agent messages.")}
          onRetry={retryOwnerMessages}
        />
      ) : null}
    </>
  )
}
