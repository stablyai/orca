import { noteGroupTurnMailed } from './bot-group-mention-handoffs'
import { liveGroupOperation } from './bot-group-peer-requests'
import type { BotGroupRuntime } from './bot-group-runtime'
import type { GroupTurnOperation } from './bot-group-turn-operation'

/** An answer's room turn, and the member it answers, who wakes on its mail. */
export type GroupAnswerTurn = GroupTurnOperation & { askerBotId: string | null }

/** The room turn a member's answer to a peer's request shows on: the live turn sending it, read
 *  before the reply is written so the reply can tell the asker the room shows it. */
export async function groupAnswerTurn(
  groups: BotGroupRuntime,
  sessionId: string,
  text: string
): Promise<GroupTurnOperation | null> {
  const turn = text.trim() ? await liveGroupOperation(groups, sessionId) : null
  return turn && groups.store.operationMessage(turn.operationId) ? turn : null
}

/** Shows the answer on that turn, after any answer it already sent; run once the reply is written,
 *  so a refused reply never shows. */
export function saveGroupPeerAnswer(
  groups: BotGroupRuntime,
  { askerBotId, ...sent }: GroupAnswerTurn,
  text: string
): void {
  const { operationId } = sent
  const message = groups.store.operationMessage(operationId)
  if (!message) {
    return
  }
  groups.store.update({
    ...message,
    turns: message.turns.map((turn) =>
      turn.operationId === operationId
        ? { ...turn, answer: turn.answer ? `${turn.answer}\n\n${text}` : text }
        : turn
    )
  })
  if (sent.wokenOperationId && askerBotId) {
    noteGroupTurnMailed(groups, sent, askerBotId)
  }
  groups.changed(message.groupId)
}
