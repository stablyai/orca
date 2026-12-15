import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../../../shared/agent-session/journal/agent-session-message-source'
import type { QueuedMessageOwed } from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'

export type QueuedMailDeps = {
  /** Read-only custody for an agent's queued mail; absent: always owed. */
  queuedAgentMessageOwed?: (sessionId: string, from: AgentMessageSource) => QueuedMessageOwed
  /** Only an automatic delivery may defer a routine report for a person's answer. */
  queueHomeReport?: (sessionId: string, from: AgentMessageSource) => boolean
}

/** A mail card asks whether it is still owed when it is handed over; anything else always is, and
 *  never waits on the mail's records to be read. */
export function queuedMessageOwed(
  deps: Pick<QueuedMailDeps, 'queuedAgentMessageOwed'>,
  sessionId: string,
  body: AgentJournalMessageItem
): (() => QueuedMessageOwed) | undefined {
  const { from } = body
  const decide = deps.queuedAgentMessageOwed
  return from && orchestrationMailNotice(from) && decide ? () => decide(sessionId, from) : undefined
}

/** Admits a card for handover and returns its owed check. Stale mail skips the admission guard, so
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
    deps.assertQueuedMessageAllowed?.(sessionId, messageId)
  }
  return owed
}
