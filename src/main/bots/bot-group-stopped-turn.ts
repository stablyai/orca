import { isWorkspaceSessionRevoked } from '../runtime/orchestration/db/bot-groups/bot-group-workspace-stops'
import { workspaceExecution } from './bot-workspace-execution'
import {
  WORKSPACE_SESSION,
  verifyWorkspacePost
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import {
  isBotGroupMemberSession,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../shared/bots/bot-group'
import { errorMessage } from '../../shared/errors/error-message'
import { UnreadableBotGroupError } from '../runtime/orchestration/db/bot-groups/bot-group-store-db'
import { assertBotRunWanted, type BotRunFields } from './bot-run-message-body'
import type { BotGroupRuntime } from './bot-group-runtime'
import { isGroupStorageBusy, retryBotGroupWrite } from './bot-group-write-retry'

export function isGroupTurnReadFailure(error: unknown): boolean {
  return error instanceof UnreadableBotGroupError || isGroupStorageBusy(error)
}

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
  if (
    turn.sessionId.startsWith(WORKSPACE_SESSION) &&
    isWorkspaceSessionRevoked(groups.db, turn.sessionId)
  ) {
    return true
  }
  const owner = turn.sessionId.startsWith(WORKSPACE_SESSION)
    ? groups.store.memberOf(turn.sessionId)
    : undefined
  if (
    owner !== undefined &&
    (!owner ||
      owner.group.id !== message.groupId ||
      owner.threadId !== message.threadId ||
      owner.member.botId !== turn.botId)
  ) {
    return true
  }
  return !(owner?.group ?? groups.store.room(message.groupId, message.threadId)).members.some(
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

export function assertGroupQueuedMessageAllowed(
  groups: BotGroupRuntime,
  sessionId: string,
  operationId: string
): void {
  if (!isBotGroupMemberSession(sessionId)) {
    return
  }
  const found = groupOperationTurn(groups, sessionId, operationId)
  if (!found) {
    throw new BotFailureError('groupRequestUnverifiable')
  }
  try {
    assertTurnActive(groups, found.message, found.turn)
  } catch (error) {
    if (!isGroupTurnReadFailure(error)) {
      recordTurnError(groups, found.message.id, operationId, error)
      groups.changed(found.message.groupId)
    }
    throw error
  }
}

/** Cards withdrawn from a member's chat never run, so their room turns read not started. */
export async function settleWithdrawnGroupTurns(
  groups: BotGroupRuntime,
  sessionId: string,
  operationIds: readonly string[]
): Promise<void> {
  await retryBotGroupWrite(groups, () => {
    for (const operationId of operationIds) {
      const found = groupOperationTurn(groups, sessionId, operationId)
      if (found && found.turn.error === undefined) {
        recordTurnError(
          groups,
          found.message.id,
          operationId,
          new BotFailureError('groupTurnInactive')
        )
        groups.changed(found.message.groupId)
      }
    }
  })
}

export function assertTurnActive(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  run?: BotRunFields
): void {
  assertBotRunWanted(run)
  if (turn.sessionId.startsWith(WORKSPACE_SESSION)) {
    const { route, identity } = workspaceExecution(groups.db, turn.sessionId)
    verifyWorkspacePost(groups.db, route, message.id, message.rootRequestId ?? message.id)
    if (
      route.botId !== turn.botId ||
      route.groupId !== message.groupId ||
      route.roomId !== (message.threadId ?? message.groupId) ||
      identity.agent !== turn.agent
    ) {
      throw new BotFailureError('groupRequestUnverifiable')
    }
  }
  if (isGroupTurnStopped(groups, message, turn)) {
    throw new BotFailureError('groupTurnInactive')
  }
  const bot = groups.runtime.bots.list().find((bot) => bot.id === turn.botId)
  if (!bot || bot.paused || !groups.runtime.bots.enabled()) {
    throw new BotFailureError('groupBotUnavailable')
  }
}

export function recordTurnError(
  groups: BotGroupRuntime,
  messageId: string,
  operationId: string,
  error: unknown
): void {
  const current = groups.store.message(messageId)
  if (current) {
    groups.store.update({
      ...current,
      turns: current.turns.map((item) =>
        item.operationId === operationId
          ? {
              ...item,
              error: errorMessage(error),
              ...(error instanceof BotFailureError ? { failure: error.data.botFailure } : {})
            }
          : item
      )
    })
  }
}
