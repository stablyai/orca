import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '../../../../shared/agent-session/journal/agent-session-message-source'
import type { QueuedMessageOwed } from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'

type OwedDeps = Pick<StructuredAgentSessionHostDeps, 'queuedAgentMessageOwed'>

import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'
import { runWithLiveBatchTurn } from '../providers/structured-agent-session-dispatch-input'
import { assertUpdateAllowsSend } from '../termination/structured-agent-session-update-admission'
import type { prepareQueuedSendDispatch } from './structured-agent-session-queued-send-pick'

/** A mail card asks whether it is still owed when it is handed over; anything else always is, and
 *  never waits on the mail's records to be read. */
export function queuedMessageOwed(
  deps: OwedDeps,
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

export async function writePreparedQueuedSend(args: {
  context: StructuredAgentSessionMutationContext
  ctx: AgentSessionTurnContext
  sessionId: string
  submissionId: string
  row: QueuedMessageRow
  expectState: 'returned' | 'waiting'
  prepared: Extract<Awaited<ReturnType<typeof prepareQueuedSendDispatch>>, { kind: 'send' }>
}): Promise<void> {
  const { context, ctx, sessionId, submissionId, row, expectState, prepared } = args
  await runWithLiveBatchTurn(
    ctx.journal,
    submissionId,
    prepared.liveTurnId,
    () => ctx.operationReceipt?.isCommitted() === true,
    async () => {
      const owed = admitQueuedMessage(context.deps, sessionId, row.messageId, row.body)
      await ctx.journal.appendSubmission(
        {
          clientMessageId: submissionId,
          origin: 'client',
          payloadFingerprint: row.fingerprint,
          body: row.body,
          ...(prepared.options ? { options: prepared.options } : {}),
          ...(prepared.targetSelection ? { targetSelection: prepared.targetSelection } : {}),
          fence: ctx.fence,
          handoverRecorded: true
        },
        { messageId: row.messageId, expect: expectState, ...(owed && { owed }) },
        ctx.operationReceipt,
        () => assertUpdateAllowsSend(context, sessionId, prepared.switchesAgent)
      )
    }
  )
}
