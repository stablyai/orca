import type { LarkBridgeDeps } from './lark-host-service-types'
import type { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import { shouldUseSingleCard } from './lark-bridge-delivery'
import { prepareLarkDispatchInput } from './lark-quoted-message'
import { larkConversationExternalId } from './lark-message-text'
import type { LarkRoutedMessage } from './lark-router'
import { openLarkMessageTurn, releaseLarkTurn, type LarkTurnUi } from './lark-status-cards'
import { deliverLarkTopicTurn, openOrReuseLarkContainer } from './lark-topic-turn'

export async function dispatchLarkInbound(
  ctx: {
    deps: LarkBridgeDeps
    turnUi: LarkTurnUi
    ackReactions: ConnectorAckReactions<string>
    now: () => number
    replyInThreadDisabled: Set<string>
    startWatching: () => void
  },
  routed: LarkRoutedMessage
): Promise<void> {
  const seam = ctx.deps.seam()
  const client = ctx.deps.getClient(routed.app.appId)
  if (!seam || !client) {
    return
  }
  const prepared = await prepareLarkDispatchInput({
    ...ctx.deps,
    client,
    routed,
    ensureChat: () => ctx.deps.host().chat?.ensure()
  })
  if (!prepared) {
    return
  }
  const { appId } = routed.app
  const { messageId } = routed.event
  ctx.startWatching()
  const emoji = shouldUseSingleCard(routed) ? 'Typing' : 'OnIt'
  const ack = client.addReaction(messageId, emoji).then((r) => r.reactionId || null)
  ctx.ackReactions.track(appId, messageId, ack)

  const { containerId, statusMessageId, replyToMessageId, existingThread } =
    await openOrReuseLarkContainer({
      client,
      routed,
      stateStore: ctx.deps.stateStore,
      replyInThreadDisabled: ctx.replyInThreadDisabled,
      now: ctx.now()
    })
  const externalId = larkConversationExternalId(appId, containerId)
  ctx.ackReactions.setConversation(appId, messageId, externalId)
  const existing = statusMessageId ? undefined : ctx.turnUi.activeSlot(externalId)
  const openTurn = () =>
    openLarkMessageTurn(
      ctx.turnUi,
      ctx.deps.stateStore,
      client,
      routed,
      externalId,
      statusMessageId,
      replyToMessageId
    )
  const turn = existing ? undefined : await openTurn()
  const { delivery, markAccepted } = await deliverLarkTopicTurn({
    ...ctx.deps,
    client,
    host: ctx.deps.host(),
    seam,
    containerId,
    externalId,
    routed,
    ...prepared,
    existingThread,
    timeoutMs: ctx.deps.topicHistoryTimeoutMs,
    now: ctx.now
  }).catch(async (error: unknown) => {
    if (turn) {
      await releaseLarkTurn(ctx.turnUi, externalId, turn, false)
    }
    throw error
  })
  if (delivery.outcome === 'accepted') {
    markAccepted()
    if (existing && (await ctx.turnUi.joinSlot(existing, messageId))) {
      return
    }
    if (!turn) {
      await openTurn()
    } else if (delivery.inTurn) {
      await releaseLarkTurn(ctx.turnUi, externalId, turn, true)
    }
    return
  }
  if (turn) {
    await releaseLarkTurn(ctx.turnUi, externalId, turn, false)
  }
  await ctx.ackReactions.clear(appId, [messageId])
}
