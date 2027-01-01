import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import type { SqlJournalQueuedMessages } from '../../agent-session-journal/store/journal-sql-queued-messages'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isOrchestrationMessage } from '../../../../shared/agent-session/journal/agent-session-message-source'
import {
  QueuedMessageNotOwedError,
  QueuedMessageWithdrawnError,
  type QueuedMessageOwed
} from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'

type OwedDeps = Pick<StructuredAgentSessionHostDeps, 'queuedAgentMessageOwed'>

/** A mail or Task card asks whether it is still owed when it is handed over; anything else always is,
 *  and never waits on orchestration's records to be read. */
function queuedMessageOwed(
  deps: OwedDeps,
  sessionId: string,
  body: AgentJournalMessageItem
): (() => QueuedMessageOwed) | undefined {
  const { from } = body
  const decide = deps.queuedAgentMessageOwed
  return isOrchestrationMessage(from) && decide ? () => decide(sessionId, from) : undefined
}

/** Admits a card for handover and returns its owed check. A stale card skips the admission guard, so
 *  the handoff withdraws it instead of the guard holding it as a failed send. */
export function admitQueuedMessage(
  deps: Pick<
    StructuredAgentSessionHostDeps,
    'queuedAgentMessageOwed' | 'assertQueuedMessageAllowed'
  >,
  sessionId: string,
  messageId: string,
  body: AgentJournalMessageItem
): (() => QueuedMessageOwed) | undefined {
  const owed = queuedMessageOwed(deps, sessionId, body)
  if (!owed || owed() !== 'stale') {
    deps.assertQueuedMessageAllowed?.(sessionId, messageId, body.typedBy)
  }
  return owed
}

/** A card whose turn ended for good returns as stopped, one that may never go is withdrawn, and one
 *  whose author lost the chat is taken back; any other refusal is held as a failed send. */
export function settleRefusedQueuedCard(
  queuedMessages: Pick<SqlJournalQueuedMessages, 'hold' | 'returnStopped' | 'withdraw'>,
  messageId: string,
  error: unknown
): Promise<unknown> {
  if (error instanceof QueuedMessageWithdrawnError) {
    return queuedMessages.withdraw([messageId])
  }
  if (error instanceof QueuedMessageNotOwedError && error.owed === 'stale') {
    return queuedMessages.withdraw([messageId], undefined, true)
  }
  return error instanceof BotFailureError && error.data.botFailure.code === 'groupTurnInactive'
    ? queuedMessages.returnStopped([messageId])
    : queuedMessages.hold({ messageIds: [messageId], reason: QUEUED_MESSAGE_PAUSED_SEND_FAILED })
}

/** Whether a card may have to wait for a stopped distro, which only Windows has. */
export async function hasQueuedAgentMail(
  queuedMessages: Pick<SqlJournalQueuedMessages, 'list'>
): Promise<boolean> {
  return (
    process.platform === 'win32' &&
    (await queuedMessages.list()).some(({ body }) => isOrchestrationMessage(body.from))
  )
}
