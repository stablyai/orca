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
import {
  assertChatNotPaused,
  assertChatNotReplyOnly
} from '../termination/structured-agent-session-update-admission'
import { usageLimitRefusal } from './structured-agent-session-queued-gate'
import { mutateQueued } from './structured-agent-session-queued-mutations'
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
    // Resume lifts the whole queue's hold; Send is the way for another agent's message.
    run: async (ctx) => {
      assertChatNotPaused(context, ctx.sessionId)
      assertChatNotReplyOnly(context, ctx.sessionId)
      const record = context.deps.store.getRecord(ctx.sessionId)
      return (
        (await usageLimitRefusal(context, ctx, record)) ?? {
          ok: true,
          value: {
            resumed: await resumeStructuredQueue(ctx.journal, ctx.fence, ctx.operationReceipt)
          }
        }
      )
    },
    // Replay must not lift a newer pause.
    replay: () => ({ resumed: false })
  }
  return mutateQueued(context, caller, params.envelope, plan)
}
