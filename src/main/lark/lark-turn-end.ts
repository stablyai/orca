// Settles what a Feishu/Lark turn's end leaves in the chat: its card, and a word when it paused.
import { zonedResetTime } from '../../shared/connectors/connector-failure-copy'
import { chatPaneKeySessionId } from '../../shared/agent-session/view/chat-pane-address'
import type { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { enqueueLocalPostRow } from '../external-conversations/local-connector-replies'
import type { LarkBridgeDeps } from './lark-bridge-types'
import { buildSettledStatusCard } from './lark-cards'
import type { LarkConversationTurns, LarkRun } from './lark-conversation-turns'
import { larkReplyAccount } from './lark-message-text'
import type { LarkReplyDrainer } from './lark-reply-drainer'
import { updateOrRecallStatusCard } from './lark-status-card-patch'
import { toActiveLarkTurnUi } from './lark-status-cards'
import { findKeptCard } from './lark-unsent-cards'

type EndedEvent = Extract<ConversationEvent, { kind: 'turn-ended' }>

export async function settleLarkTurnEnd(
  deps: LarkBridgeDeps & {
    turns: LarkConversationTurns
    ackReactions: ConnectorAckReactions<string>
    drainer: LarkReplyDrainer
  },
  appId: string,
  event: EndedEvent,
  nowMs: number,
  apply: (run: LarkRun) => Promise<void>
): Promise<void> {
  const { answers = [] } = event
  const { externalId } = event.conversation
  const outboxed = event.stateOnly === true && Boolean(deps.replyJournal?.())
  const slot = await deps.turns.run(externalId, async (run) => {
    await apply(run)
    const ended = await deps.turns.ended(run, event)
    if (event.paused) {
      await closeLarkCards(deps, appId, externalId, 'failed', answers)
      await notePausedTurn(deps, appId, event)
    }
    return ended
  })
  if (!outboxed && !slot) {
    void deps.ackReactions.clear(appId, answers).catch(() => undefined)
  }
  // The outbox's answers find their cards themselves.
  const ended = slot && !outboxed ? toActiveLarkTurnUi(slot) : undefined
  await deps.drainer.handleTurnEnded(appId, event, ended, nowMs)
}

/** Closes the conversation's cards that no answer will: those of these requests, or all of them. */
export async function closeLarkCards(
  { stateStore, getClient }: Pick<LarkBridgeDeps, 'stateStore' | 'getClient'>,
  appId: string,
  externalId: string,
  kind: 'failed' | 'stopped',
  requests?: readonly string[]
): Promise<void> {
  const client = getClient(appId)
  for (const card of stateStore.listPendingStatusCards(appId, externalId)) {
    const left = requests ? card.deliveryIds.filter((id) => !requests.includes(id)) : []
    if (card.patchedAnswerDeliveryId || (requests && left.length === card.deliveryIds.length)) {
      continue
    }
    // Standing for no request, one that can't be closed now is the next sweep's.
    const closing = { ...card, deliveryIds: left }
    stateStore.upsertPendingStatusCard(closing)
    if (client && left.length === 0) {
      const id = await findKeptCard(client, stateStore, closing).catch(() => null)
      const settled = buildSettledStatusCard({ kind })
      if (id) {
        await updateOrRecallStatusCard(client, stateStore, appId, id, settled).catch(() => false)
      }
    }
  }
}

/** A paused turn answers later, so it has no reply yet: says so. */
async function notePausedTurn(
  { replyJournal, getBotNameForApp }: LarkBridgeDeps,
  appId: string,
  { conversation, failure, at, turnId, paneKey }: EndedEvent
): Promise<void> {
  const resetsAt = failure?.usageLimit?.resetsAt
  const when = resetsAt
    ? `at ${zonedResetTime(resetsAt, at, failure.timeZone)}`
    : 'when usage resets'
  await enqueueLocalPostRow(replyJournal?.(), {
    account: larkReplyAccount(appId, conversation.externalId),
    postId: `paused:${turnId ?? at}`,
    conversation,
    sessionId: chatPaneKeySessionId(paneKey) ?? paneKey,
    text: `Usage limit reached. ${getBotNameForApp(appId)} continues ${when}.`
  })
}
