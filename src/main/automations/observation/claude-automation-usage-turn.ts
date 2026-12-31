import type { AutomationClaudeChatTurn } from '#shared/backend/backend-service-constants'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'

export function claudeUsageTurn(
  turn: NonNullable<ReturnType<typeof readAgentJournalTurn>>,
  submission: AgentJournalSnapshot['submissions'][number] | undefined,
  turnItemId: string,
  items: readonly AgentJournalRenderItem[]
): AutomationClaudeChatTurn | undefined {
  const { startedAt, completedAt, userItemId } = turn
  const promptItemId = submission?.providerItemId
  const replyItemId = items.findLast(
    (item) =>
      !item.agentId &&
      item.turnScope?.kind === 'turn' &&
      item.turnScope.turnItemId === turnItemId &&
      item.body.kind === 'message' &&
      item.body.role === 'assistant'
  )?.itemId
  if (
    turn.steered ||
    !startedAt ||
    !completedAt ||
    completedAt < startedAt ||
    !submission ||
    !promptItemId ||
    !replyItemId ||
    (userItemId !== promptItemId &&
      userItemId !== agentJournalSubmissionKey(submission.clientMessageId))
  ) {
    return undefined
  }
  const prompt = parseAgentJournalItemKey(promptItemId)
  const reply = parseAgentJournalItemKey(replyItemId)
  if (
    prompt?.provider === 'claude' &&
    reply?.provider === 'claude' &&
    prompt.sessionId === reply.sessionId
  ) {
    return {
      sessionId: prompt.sessionId,
      promptUuid: prompt.uuid,
      replyUuid: reply.uuid,
      startedAt,
      completedAt
    }
  }
  return undefined
}
