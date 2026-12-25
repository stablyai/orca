// Resume commits its receipt with its effect, so a lost reply replays without lifting a newer pause.

import type {
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult
} from '#shared/agent-session/agent-session-wire'
import type { AgentSessionQueuedMessagesResumeResult } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import {
  journalRowReceiptResult,
  type MutationPlan
} from '../operations/structured-agent-session-mutation-plans'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import { usageLimitRefusal } from './structured-agent-session-queued-gate'
import { mutateQueued, queuedCardLeavesProvider } from './structured-agent-session-queued-mutations'
import { resumeStructuredQueue } from './structured-agent-session-queued-pause'

/** Lift queue pauses, preserving per-card holds for explicit Send; no-op when unpaused. */
export function resumeStructuredAgentQueue(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: { envelope: AgentSessionMutationEnvelope }
): Promise<AgentSessionMutationResult<AgentSessionQueuedMessagesResumeResult>> {
  const plan: MutationPlan<AgentSessionQueuedMessagesResumeResult> = {
    method: 'agentSession.queuedMessagesResume',
    fields: {},
    conversationWrite: true,
    commandReceipt: {
      result: (row) => journalRowReceiptResult(row, 'tombstone'),
      binding: { at: 'last', kinds: ['tombstone'], answer: 'journal-row' },
      unwritten: () => ({ kind: 'no-op', outcome: { kind: 'queue-resume', resumed: false } })
    },
    run: async (ctx) => {
      const record = context.deps.store.getRecord(ctx.sessionId)
      const limited = await usageLimitRefusal(context, ctx, record)
      if (limited) {
        const next = (await ctx.journal.queuedMessages.list()).find(
          (card) => card.state === 'waiting' && card.holdReason === null
        )
        if (!next || !queuedCardLeavesProvider(context, record, next)) {
          return limited
        }
      }
      const resumed = await resumeStructuredQueue(ctx.journal, ctx.fence, ctx.operationReceipt)
      return { ok: true, value: { resumed } }
    },
    // Replay must not lift a newer pause.
    replay: () => ({ resumed: false })
  }
  return mutateQueued(context, caller, params.envelope, plan)
}
