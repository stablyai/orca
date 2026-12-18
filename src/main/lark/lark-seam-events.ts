// Dispatches ExternalConversationSeam events to Lark prompt, activity, unlink, and turn-end handlers.
import type { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import { clearTrailingPatchTimer, dispatchLarkActivityPatch } from './lark-activity-patch'
import type { LarkBridgeDeps } from './lark-bridge-types'
import { parseLarkConversationExternalId } from './lark-message-text'
import { handleLarkPromptSeamEvent } from './lark-prompt-delivery'
import type { LarkReplyDrainer } from './lark-reply-drainer'
import { patchLiveStatusCard } from './lark-status-card-patch'
import { settleLarkTurnEnd } from './lark-status-card-updater'
import type { LarkTurnUi } from './lark-status-cards'

export async function dispatchLarkSeamEvent(params: {
  deps: LarkBridgeDeps
  turnUi: LarkTurnUi
  ackReactions: ConnectorAckReactions<string>
  drainer: LarkReplyDrainer
  replyInThreadDisabled: Set<string>
  now: () => number
  patchThrottleMs: number
  isWatching: () => boolean
  event: ConversationSnapshot | ConversationEvent
}): Promise<void> {
  const { deps, turnUi, ackReactions, drainer, replyInThreadDisabled, event } = params
  if (event.kind === 'snapshot' || event.conversation.source !== 'lark') {
    return
  }
  const { externalId } = event.conversation
  const parsed = parseLarkConversationExternalId(externalId)
  if (!parsed) {
    return
  }
  if (event.kind === 'turn-started') {
    turnUi.bindTurnId(externalId, event.at, event.deliveryId)
  }
  const client = deps.getClient(parsed.appId)
  if (
    client &&
    (await handleLarkPromptSeamEvent({
      ...deps,
      client,
      router: deps.getRouter(),
      replyInThreadDisabled,
      appId: parsed.appId,
      activeTarget: turnUi.turns.get(externalId)?.[0]?.meta,
      event
    }))
  ) {
    return
  }
  if (event.kind === 'unlinked') {
    turnUi.turns.get(externalId)?.forEach((s) => clearTrailingPatchTimer(s.meta))
    await ackReactions.clearConversation(parsed.appId, externalId)
    return
  }
  if (event.kind === 'activity') {
    const { stateStore } = deps
    await dispatchLarkActivityPatch({
      ...deps,
      turns: turnUi.turns,
      externalId,
      event,
      now: params.now,
      patchThrottleMs: params.patchThrottleMs,
      isWatching: params.isWatching,
      patchCard: (c, id, msgId, card) => patchLiveStatusCard(c, stateStore, id, msgId, card)
    })
    return
  }
  if (event.kind === 'turn-ended') {
    await settleLarkTurnEnd(
      turnUi,
      ackReactions,
      drainer,
      parsed.appId,
      event,
      Boolean(deps.replyJournal?.()),
      params.now()
    )
  }
}
