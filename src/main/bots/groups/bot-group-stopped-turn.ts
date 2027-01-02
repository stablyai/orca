import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { StructuredAgentSessionRequestFailure } from '../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { requireStructuredHost } from '../hosts/bot-structured-host'
import { BotFailureError } from '../../../shared/bots/core/bot-failure-copy'
import {
  isBotGroupMemberSession,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../../shared/bots/groups/bot-group'
import { errorMessage } from '../../../shared/errors/error-message'
import { UnreadableBotGroupError } from '../../runtime/orchestration/db/bot-groups/bot-group-store-db'
import { assertBotRunWanted, type BotRunFields } from '../runs/bot-run-message-body'
import type { BotGroupRuntime } from './bot-group-runtime'
import { isGroupStorageBusy, retryBotGroupWrite } from './bot-group-write-retry'

export class ThreadDeletionInProgressError extends Error {
  constructor(readonly settled: Promise<void>) {
    super('Thread deletion is in progress.')
    this.name = 'ThreadDeletionInProgressError'
  }
}

export function isGroupTurnReadFailure(error: unknown): boolean {
  return (
    error instanceof UnreadableBotGroupError ||
    error instanceof ThreadDeletionInProgressError ||
    isGroupStorageBusy(error)
  )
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
  const group = groups.store.get(message.groupId)
  const members = message.threadId
    ? group.threads?.find((thread) => thread.id === message.threadId)?.members
    : group.members
  return !(members ?? []).some(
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

/** A refused agent switch: the room keeps the reason, and no card stays, as no room can send one again. */
export async function settleRefusedGroupSwitch(
  groups: BotGroupRuntime,
  failure: StructuredAgentSessionRequestFailure
): Promise<void> {
  const refused = (await failure.read())?.submissions.find(
    (send) =>
      send.rejection?.kind === 'agentSwitchFailed' &&
      agentJournalSubmissionKey(send.clientMessageId) === failure.id
  )
  const operationId = refused?.queuedMessageId ?? refused?.clientMessageId
  const found = operationId && groupOperationTurn(groups, failure.sessionId, operationId)
  // The mail lane sends its own refused mail again.
  if (!found || found.turn.mailbox) {
    return
  }
  await retryBotGroupWrite(groups, () => {
    recordTurnError(groups, found.message.id, operationId, refused?.reason)
    groups.changed(found.message.groupId)
  })
  const { journal } = await (
    await requireStructuredHost(groups.runtime)
  ).conversation(failure.sessionId)
  await journal.queuedMessages.withdraw([operationId])
}

export function assertTurnActive(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  run?: BotRunFields
): void {
  assertBotRunWanted(run)
  const deleting = message.threadId
    ? groups.threadDeletionInFlight?.(message.groupId, message.threadId)
    : undefined
  if (deleting) {
    throw new ThreadDeletionInProgressError(deleting)
  }
  if (isGroupTurnStopped(groups, message, turn)) {
    throw new BotFailureError('groupTurnInactive')
  }
  const bot = groups.runtime.parts.bots.records.list().find((bot) => bot.id === turn.botId)
  if (!bot || bot.paused || !groups.runtime.parts.bots.records.enabled()) {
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
