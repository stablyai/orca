import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { isBotProseBlock } from '../../shared/bot-quiet-result'
import type { BotGroupTurn } from '../../shared/bots/bot-group'
import { indexBotGroupTurnStretches } from '../../shared/bots/bot-group-journal'
import { botGroupTurnContinued } from '../../shared/bots/bot-group-turn-operations'
import {
  botGroupSendOperation,
  type BotGroupTakesOver,
  type GroupJournal
} from '../../shared/bots/bot-group-turn-takeovers'
import type { BotGroupRuntime } from './bot-group-runtime'

const isBotProse = ({ body }: AgentJournalRenderItem) =>
  body.kind === 'message' && body.role === 'assistant' && body.blocks.some(isBotProseBlock)

/** Saves, on each member's mail steered into this ended turn, whose words follow it there, so a
 *  room can show the exchange with them. Call inside the store's transaction. */
export function settleKeptGroupMail(
  groups: Pick<BotGroupRuntime, 'store'>,
  snapshot: GroupJournal,
  turnItemId: string,
  { operationId: answering, sessionId }: Pick<BotGroupTurn, 'operationId' | 'sessionId'>,
  takesOver: BotGroupTakesOver
): boolean {
  const steered = snapshot.submissions.filter(
    ({ dispatchState, answeredInTurn }) =>
      dispatchState === 'accepted' &&
      answeredInTurn?.via === 'steer' &&
      answeredInTurn.turnItemId === turnItemId
  )
  if (!steered.length) {
    return false
  }
  // A later person post takes the turn over from its own row on, words and all.
  const earlier = botGroupTurnContinued(snapshot, turnItemId, takesOver)
  const read = earlier.length ? indexBotGroupTurnStretches(snapshot, takesOver) : undefined
  const stretches = earlier.map((operationId) => ({
    operationId,
    items: read?.(operationId).items ?? []
  }))
  // Codex may reuse the opener's provider id for a steer.
  const openers = new Set(
    snapshot.submissions
      .filter(({ answeredInTurn }) => answeredInTurn?.via !== 'steer')
      .map(({ providerItemId }) => providerItemId)
  )
  let changed = false
  for (const submission of steered) {
    const operationId = botGroupSendOperation(submission)
    const message = groups.store.operationMessage(operationId)
    const kept = message?.turns.find(
      (turn) => turn.operationId === operationId && turn.sessionId === sessionId
    )
    if (!message || !kept?.mailbox || !(message.requester || message.answeredLines)) {
      continue
    }
    const promptKey = agentJournalSubmissionKey(submission.clientMessageId)
    const providerKey = openers.has(submission.providerItemId) ? null : submission.providerItemId
    const isPrompt = ({ itemId }: AgentJournalRenderItem) =>
      itemId === promptKey || itemId === providerKey
    const joined = stretches.findIndex(({ items }) => items.some(isPrompt))
    const next = stretches
      .slice(joined === -1 ? stretches.length : joined)
      .find(({ items }) => items.slice(items.findIndex(isPrompt) + 1).some(isBotProse))
    const keptBy = next?.operationId ?? answering
    if (kept.keptBy === keptBy) {
      continue
    }
    groups.store.update({
      ...message,
      turns: message.turns.map((turn) =>
        turn === kept ? { ...turn, reply: null, openerKeepsTurn: true, keptBy } : turn
      )
    })
    changed = true
  }
  return changed
}
