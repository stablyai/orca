import React from 'react'
import type { ActivityInboxView } from '#shared/agent-status/presentation/agents-view-thread-filters'
import type { OwnerMessageHost } from '@/lib/owner-messages/owner-message-hosts'
import { appStoreActions } from '@/store/actions'
import {
  ActivityInboxMessagesOmitted,
  ActivityInboxMessagesReadFailed
} from './ActivityInboxMessagesReadFailed'
import { ActivityInboxViewSwitch } from './ActivityInboxViewSwitch'

export function ActivityInboxViewHeader({
  view,
  messageReadFailures,
  messagesUnknown,
  messagesOmitted
}: {
  view: ActivityInboxView
  messageReadFailures: readonly OwnerMessageHost[]
  messagesUnknown: boolean
  messagesOmitted: number
}): React.JSX.Element {
  return (
    <>
      <ActivityInboxViewSwitch view={view} onChange={appStoreActions.setActivityInboxView} />
      {messagesUnknown ? <ActivityInboxMessagesReadFailed hosts={messageReadFailures} /> : null}
      {messagesOmitted > 0 ? <ActivityInboxMessagesOmitted count={messagesOmitted} /> : null}
    </>
  )
}
