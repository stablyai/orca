import type { ThreadNotificationIdentity } from '#shared/notifications/thread-snooze'
import type { SavedThread } from '../thread-record'

export function notificationIdentity(record: SavedThread): ThreadNotificationIdentity {
  return {
    sentAt: record.sentAt ?? record.promptAt ?? record.at,
    promptId: record.promptId,
    promptAt: record.promptAt,
    promptInteractionId: record.promptInteractionId,
    agent: record.agent,
    provider: record.provider ?? undefined,
    requests: record.snoozedPromptIds,
    faultAt: typeof record.snoozedFault === 'number' ? record.snoozedFault : undefined
  }
}
