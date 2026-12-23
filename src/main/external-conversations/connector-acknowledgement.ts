import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { ConnectorMessage, ReplyTarget } from './external-conversation-types'
import type {
  RequestDelivery,
  SendDelivery,
  ThreadDelivery
} from '../connector-cloud/connector-deliveries'
import type { EndedTurnReplies } from './external-conversation-reply-fill'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import { readThreadMute } from './external-conversation-link-writes'
import {
  slackPlaceOfConversation,
  slackThreadRefOfLink,
  type SlackPlace
} from '../../shared/connectors/slack-mirror-state'
import type { ConnectorTransport } from '../connector-cloud/connector-machine'
import type { ConnectorCallObserver } from '../connector-cloud/connector-transport'
import type {
  ConnectorActionArgs,
  ConnectorActionVerb
} from '../../shared/connector-action-contract'

/** Per HTTP request: a loss, mid-flight abort or 5xx may have reached Slack (uncertain), a 2xx/3xx
 *  answer was delivered, and a 4xx (a 401 before a failed renewal too) reached nothing. */
export function observeSlackAction(cloud: ConnectorTransport, signal?: AbortSignal) {
  let current = signal
  let started = false
  let delivered = false
  let uncertain = false
  const requests: ConnectorCallObserver = {
    requestStarted: () => {
      started = current?.aborted !== true
    },
    requestSettled: (status) => {
      if (started && (typeof status !== 'number' || status >= 500)) {
        uncertain = true
      } else if (started && typeof status === 'number' && status < 400) {
        delivered = true
      }
      started = false
    },
    callStarted: () => {},
    callSettled: () => {},
    noRequest: () => {}
  }
  const transport: ConnectorTransport = {
    async call(path, body, schema, options) {
      current = signal ?? options?.signal
      const result = await cloud.call(path, body, schema, { ...options, requests })
      uncertain ||= !result.ok && result.error === 'post_uncertain'
      return result
    }
  }
  return { transport, delivered: () => delivered, uncertain: () => uncertain }
}

/** Only a ref whose destination Orca can already prove is this conversation. */
function postsToSlackConversation(target: ReplyTarget | null | undefined, ref?: string): boolean {
  if (target?.key.source !== 'slack') {
    return false
  }
  if (!ref) {
    return true
  }
  const place = slackPlaceOfConversation({
    ...target.key,
    ...(target.slackPlace ? { slackPlace: target.slackPlace } : {})
  })
  if (!place) {
    return false
  }
  const channel = `slack:${place.teamId}:${place.channelId}`
  const thread = `${channel}:${place.threadTs ?? place.channelId}`
  const named = slackThreadRefOfLink(ref) ?? ref
  return named === thread || (place.threadTs === null && named === channel)
}

export function slackActionAcknowledgement(
  sessionId: string,
  target: ReplyTarget | null | undefined,
  verb: ConnectorActionVerb,
  ref: string | undefined,
  args: ConnectorActionArgs
) {
  if (verb === 'react') {
    return ref?.startsWith('slack:') && args.remove !== true
      ? connectorAcknowledgement(sessionId, target, ref)
      : undefined
  }
  if (
    (verb === 'reply' || verb === 'post' || verb === 'attach') &&
    args.upload === undefined &&
    args.stage !== true &&
    args.postAt === undefined &&
    args.title === undefined &&
    postsToSlackConversation(target, ref)
  ) {
    return connectorAcknowledgement(sessionId, target)
  }
  return undefined
}

/** Prepare evidence from the running turn's opener and proven steers. The outbox keeps it only
 *  for directed rows until they settle, including across a restart after the cloud call. */
export function connectorAcknowledgement(
  sessionId: string,
  target: ReplyTarget | null | undefined,
  messageRef?: string
) {
  if (target?.key.source !== 'slack' || !target.bot || target.turnId === null) {
    return undefined
  }
  const host = getStructuredAgentSessionHost()
  const journal = host?.deps.store.connectorReplies()
  const work = host?.publishedWork(sessionId)
  const turn = work?.activeTurn?.item
  const epoch = work?.promptStandings?.cursor.epoch
  if (!journal || !turn || !epoch) {
    return undefined
  }
  const opener = work.activeTurnOpener?.body
  const stamps =
    opener?.kind === 'message'
      ? [opener.connectorDelivery, ...(opener.connectorClaim?.origin ?? [])]
      : []
  const openerKeys = stamps.flatMap((stamp) =>
    stamp?.conversation.source === 'slack' &&
    stamp.conversation.externalId === target.key.externalId
      ? (stamp.directedSlack ?? []).map(({ deliveryId }) => ({
          account: stamp.account,
          deliveryId
        }))
      : []
  )
  const write = async (evidence: Parameters<typeof journal.acknowledge>[0]) => {
    try {
      return await journal.acknowledge(evidence)
    } catch (error) {
      console.warn('[connector] could not save reply acknowledgement', error)
      return []
    }
  }
  return async () => {
    const keys = await write({
      sessionId,
      epoch,
      externalId: target.key.externalId,
      turnItemId: turn.itemId,
      openerKeys,
      ...(messageRef === undefined ? {} : { messageRef })
    })
    return keys.length ? () => write({ sessionId, epoch, refused: keys }) : undefined
  }
}

/** A crash can land after the mute saved and before its acknowledgement joined the outbox. */
export function savedSlackLeave(
  store: ExternalConversationLinkStore,
  externalId: string,
  turn: EndedTurnReplies
): boolean {
  const started = turn.turnStartedAt ?? turn.postsSince
  if (started === undefined) {
    return false
  }
  const thread = readThreadMute(store, { source: 'slack', externalId })
  return typeof thread === 'object' && thread?.muted === true && thread.leaveLine === started
}

function directedSlackRequest(delivery: RequestDelivery, slackPlace?: SlackPlace | null) {
  const { asker, conversation, deliveryId } = delivery
  if (
    conversation.source !== 'slack' ||
    !asker ||
    asker.app ||
    asker.via ||
    (delivery.kind === 'send' && delivery.resume)
  ) {
    return []
  }
  const place = slackPlaceOfConversation({
    ...conversation,
    ...(slackPlace ? { slackPlace } : {})
  })
  if (!place || place.channelId !== asker.place.id) {
    return []
  }
  const directed = place.channelId.startsWith('D')
    ? asker.place.kind === 'direct_message'
    : (asker.place.kind === 'channel' ||
        asker.place.kind === 'public_channel' ||
        asker.place.kind === 'private_channel') &&
      (delivery.mentioned === true || delivery.bareMention === true)
  return directed
    ? [{ deliveryId, ...(asker.messageRef ? { messageRef: asker.messageRef } : {}) }]
    : []
}

export function connectorDeliveryReply(
  account: string | null,
  delivery: ThreadDelivery,
  later: readonly SendDelivery[],
  slackPlace?: SlackPlace | null
): Pick<ConnectorMessage, 'reply'> {
  if (!account) {
    return {}
  }
  if (delivery.kind === 'answer') {
    return { reply: { account } }
  }
  if (delivery.kind !== 'start' && delivery.kind !== 'send') {
    return {}
  }
  const directedSlack = [delivery, ...later].flatMap((entry) =>
    directedSlackRequest(entry, slackPlace)
  )
  return {
    reply: {
      account,
      ...(later.length ? { carried: later.map((next) => next.deliveryId) } : {}),
      ...(directedSlack.length ? { directedSlack } : {})
    }
  }
}
