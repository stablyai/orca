import type { ActivityInboxView } from '#shared/agent-status/presentation/agents-view-thread-filters'
import type { OwnerMessageHost } from '@/lib/owner-messages/owner-message-hosts'
import { useOwnerMessageReadGaps } from '@/lib/owner-messages/owner-messages'
import { useAppStoreKey } from '@/store/use-app-store-keys'

/** The list Activity shows, and what it could not read of agent messages while that list includes them. */
export function useActivityInboxView(): {
  view: ActivityInboxView
  messagesOnly: boolean
  messageReadFailures: readonly OwnerMessageHost[]
  messagesUnknown: boolean
  messagesOmitted: number
} {
  const view = useAppStoreKey('activityInboxView')
  const { failedHosts, omitted } = useOwnerMessageReadGaps()
  const showsMessages = view !== 'notifications'
  return {
    view,
    messagesOnly: view === 'messages',
    messageReadFailures: failedHosts,
    messagesUnknown: showsMessages && failedHosts.length > 0,
    messagesOmitted: showsMessages ? omitted : 0
  }
}
