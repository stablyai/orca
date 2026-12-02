import { slackPlaceOf, slackThreadRefOfLink } from '../../shared/connectors/slack-mirror-state'
import type { ConnectorConversation } from '../../shared/connectors/connector-cloud-contract'
import { slackChannelIdOf } from '../../shared/connector-place-names'
import { connectorPostAttempts } from '../external-conversations/connector-post-attempts'

/** A post can name a thread without naming a message in it. */
function slackRefInReplyThread(
  conversation: ConnectorConversation | null,
  ref: string | undefined,
  posting: boolean
): string | undefined {
  const value = ref?.trim()
  if (conversation?.source !== 'slack' || !value?.startsWith('slack:')) {
    return undefined
  }
  const place = slackPlaceOf(conversation.externalId)
  const [, team, channel, thread, message, extra] = value.split(':')
  if (
    place &&
    extra === undefined &&
    (posting || (message && /^\d+\.\d+$/.test(message))) &&
    place.teamId === team &&
    place.channelId === channel &&
    (place.threadTs === null || place.threadTs === (thread || message))
  ) {
    return conversation.externalId
  }
  return undefined
}

/** Reactions can reach a reply via a permalink that omits its parent. */
function slackLinkInReplyThread(
  conversation: ConnectorConversation | null,
  ref: string | undefined,
  posting: boolean
): string | undefined {
  const link = ref?.trim()
  if (conversation?.source !== 'slack' || !link) {
    return undefined
  }
  if (posting) {
    const threadRef = slackThreadRefOfLink(link)
    if (threadRef) {
      return slackRefInReplyThread(conversation, threadRef, true)
    }
  }
  const url = URL.parse(link)
  if (!url || url.protocol !== 'https:' || !/^(?:.+\.)?slack\.com$/.test(url.hostname)) {
    return undefined
  }
  const place = slackPlaceOf(conversation.externalId)
  const workspace = /^\/client\/([A-Z0-9]+)\//i.exec(url.pathname)?.[1]
  const digits = /\/p(\d{7,})\/?$/i.exec(url.pathname)?.[1]
  const parent = url.searchParams.get('thread_ts')
  if (
    place &&
    digits &&
    slackChannelIdOf(link).toUpperCase() === place.channelId &&
    (!workspace || workspace.toUpperCase() === place.teamId)
  ) {
    const thread =
      parent && /^\d{1,12}\.\d{1,8}$/.test(parent)
        ? parent
        : posting
          ? `${digits.slice(0, -6)}.${digits.slice(-6)}`
          : null
    if (!thread || place.threadTs === null || place.threadTs === thread) {
      return conversation.externalId
    }
  }
  return undefined
}

export function trackSlackThreadAction({
  paneKey,
  conversation,
  ref,
  posting,
  postId,
  wakingThread
}: {
  paneKey: string
  conversation: ConnectorConversation | null
  ref?: string
  posting: boolean
  postId?: string
  wakingThread?: string
}): { refused?: () => void; settled: (target: unknown) => void } | undefined {
  if (conversation?.source !== 'slack' && wakingThread === undefined) {
    return undefined
  }
  const known = wakingThread ?? slackRefInReplyThread(conversation, ref, posting)
  const pending = known ?? slackLinkInReplyThread(conversation, ref, posting)
  const refused =
    pending === undefined ? undefined : connectorPostAttempts.attempted(paneKey, postId, pending)
  return {
    ...(refused ? { refused } : {}),
    settled: (target) => {
      if ((!posting && known) || !target || typeof target !== 'object' || !('ref' in target)) {
        return
      }
      if (typeof target.ref !== 'string') {
        return
      }
      const resolved = slackRefInReplyThread(conversation, target.ref, posting)
      if (resolved !== pending) {
        refused?.()
        if (resolved !== undefined) {
          connectorPostAttempts.attempted(paneKey, postId, resolved)
        }
      }
    }
  }
}
