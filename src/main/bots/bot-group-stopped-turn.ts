import type { BotGroupMessage, BotGroupTurn } from '../../shared/bots/bot-group'
import type { BotGroupRuntime } from './bot-group-runtime'

export function groupOperationTurn(
  groups: BotGroupRuntime,
  sessionId: string,
  operationId: string
): { message: BotGroupMessage; turn: BotGroupTurn } | undefined {
  const message = groups.store.operationMessage(operationId)
  const turn = message?.turns.find(
    (turn) => turn.operationId === operationId && turn.sessionId === sessionId
  )
  return message && turn ? { message, turn } : undefined
}

export function isGroupTurnStopped(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  turn: BotGroupTurn
): boolean {
  return !groups.store
    .room(message.groupId, message.threadId)
    .members.some(
      (member) =>
        member.sessionId === turn.sessionId &&
        (member.stoppedThroughSequence ?? 0) < (message.rootSequence ?? message.sequence)
    )
}

/** The room message of a member's queued card when the room no longer runs that turn. */
export function stoppedGroupQueuedMessage(
  groups: BotGroupRuntime,
  sessionId: string,
  operationId: string
): BotGroupMessage | undefined {
  const found = groupOperationTurn(groups, sessionId, operationId)
  return found && isGroupTurnStopped(groups, found.message, found.turn) ? found.message : undefined
}
