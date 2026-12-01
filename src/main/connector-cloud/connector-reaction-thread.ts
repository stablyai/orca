import { slackPlaceOf } from '../../shared/connectors/slack-mirror-state'
import type { ConnectorConversation } from '../../shared/connectors/connector-cloud-contract'

/** Slack message refs carry the parent thread as well as the message being reacted to. */
export function reactionInReplyThread(
  conversation: ConnectorConversation | null,
  ref: unknown
): string | undefined {
  if (conversation?.source !== 'slack' || typeof ref !== 'string' || !ref.startsWith('slack:')) {
    return undefined
  }
  const place = slackPlaceOf(conversation.externalId)
  const [, team, channel, thread, message, extra] = ref.split(':')
  if (
    place &&
    extra === undefined &&
    message &&
    /^\d+\.\d+$/.test(message) &&
    place.teamId === team &&
    place.channelId === channel &&
    (place.threadTs === null || place.threadTs === (thread || message))
  ) {
    return conversation.externalId
  }
  return undefined
}
