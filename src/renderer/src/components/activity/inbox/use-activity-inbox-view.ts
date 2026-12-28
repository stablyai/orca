import type { ActivityInboxView } from '#shared/agent-status/presentation/agents-view-thread-filters'
import type { OwnerMessageHost } from './owner-message-hosts'
import { useOwnerMessageReadFailures } from './owner-messages'
import { useAppStoreKey } from '@/store/use-app-store-keys'

/** The list Activity shows, and the computers whose messages it could not read while that list includes them. */
export function useActivityInboxView(): {
  view: ActivityInboxView
  messagesOnly: boolean
  messageReadFailures: readonly OwnerMessageHost[]
  messagesUnknown: boolean
} {
  const view = useAppStoreKey('activityInboxView')
  const messageReadFailures = useOwnerMessageReadFailures()
  return {
    view,
    messagesOnly: view === 'messages',
    messageReadFailures,
    // An empty list would claim there are no messages.
    messagesUnknown: view !== 'chats' && messageReadFailures.length > 0
  }
}
