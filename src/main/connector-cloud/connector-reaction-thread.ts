import { slackPlaceOf } from '../../shared/connectors/slack-mirror-state'
import type { ConnectorConversation } from '../../shared/connectors/connector-cloud-contract'
import { slackChannelIdOf } from '../../shared/connector-place-names'
import { connectorPostAttempts } from '../external-conversations/connector-post-attempts'

/** Slack message refs carry the parent thread as well as the message being reacted to. */
function reactionInReplyThread(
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

/** A pasted message link may omit the parent thread. The cloud's response can settle it later. */
function possibleSlackReactionThread(
  conversation: ConnectorConversation | null,
  ref: string | undefined
): string | undefined {
  const link = ref?.trim()
  if (conversation?.source !== 'slack' || !link) {
    return undefined
  }
  const url = URL.parse(link)
  if (!url || url.protocol !== 'https:' || !/^(?:.+\.)?slack\.com$/.test(url.hostname)) {
    return undefined
  }
  const place = slackPlaceOf(conversation.externalId)
  const workspace = /^\/client\/([A-Z0-9]+)\//i.exec(url.pathname)?.[1]
  const thread = url.searchParams.get('thread_ts')
  if (
    place &&
    /\/p\d{7,}\/?$/i.test(url.pathname) &&
    slackChannelIdOf(link).toUpperCase() === place.channelId &&
    (!workspace || workspace.toUpperCase() === place.teamId) &&
    (!thread || place.threadTs === null || place.threadTs === thread)
  ) {
    return conversation.externalId
  }
  return undefined
}

export function trackSlackReaction(
  paneKey: string,
  conversation: ConnectorConversation | null,
  ref: string | undefined,
  wakingThread: string | undefined
): { refused?: () => void; settled: (target: unknown) => void } | undefined {
  if (conversation?.source !== 'slack' && wakingThread === undefined) {
    return undefined
  }
  const known = wakingThread ?? reactionInReplyThread(conversation, ref)
  const pending = known ?? possibleSlackReactionThread(conversation, ref)
  const refused =
    pending === undefined ? undefined : connectorPostAttempts.attempted(paneKey, undefined, pending)
  return {
    ...(refused ? { refused } : {}),
    settled: (target) => {
      if (known || !target || typeof target !== 'object' || !('ref' in target)) {
        return
      }
      if (typeof target.ref !== 'string') {
        return
      }
      const resolved = reactionInReplyThread(conversation, target.ref)
      if (resolved !== pending) {
        refused?.()
        if (resolved !== undefined) {
          connectorPostAttempts.attempted(paneKey, undefined, resolved)
        }
      }
    }
  }
}
