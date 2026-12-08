import type {
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'
import type {
  AgentSessionQueueBatch,
  AgentSessionQueuedMessagesSendAllResult
} from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { refuseUnclassified } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import { captureHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { journalRowReceiptResult } from '../operations/structured-agent-session-mutation-plans'
import { usageLimitRefusal } from './structured-agent-session-queued-gate'
import { mutateQueued } from './structured-agent-session-queued-mutations'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'

function invalid(message: string) {
  return {
    ok: false as const,
    refusal: refuseUnclassified('agent_session_operation_invalid', message)
  }
}

export function sendAllQueuedStructuredAgentMessages(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: { envelope: AgentSessionMutationEnvelope; batch: AgentSessionQueueBatch },
  keptAgentPending: (sessionId: string) => Promise<boolean>
): Promise<AgentSessionMutationResult<AgentSessionQueuedMessagesSendAllResult>> {
  const { envelope, batch } = params
  const clientMessageId = envelope.clientOperationId
  return mutateQueued(context, caller, envelope, {
    method: 'agentSession.queuedMessagesSendAll',
    fields: { batch },
    conversationWrite: true,
    commandReceipt: {
      result: (row) => journalRowReceiptResult(row, 'submission'),
      binding: { at: 'last', kinds: ['submission'], answer: 'journal-row' }
    },
    run: async (ctx) => {
      if (await context.readStopping(ctx.sessionId)) {
        return invalid('Wait for the agent to stop before sending the queue.')
      }
      if (!context.sessions.get(ctx.sessionId)?.child && (await keptAgentPending(ctx.sessionId))) {
        return invalid('Wait for the agent to finish before sending the queue.')
      }
      const limited = await usageLimitRefusal(context, ctx)
      if (limited) {
        return limited
      }
      await ctx.journal.appendQueueBatch(
        batch,
        clientMessageId,
        ctx.fence,
        () =>
          captureHostStructuredAgentSessionWork(
            { store: context.deps.store, sessions: context.sessions },
            ctx.sessionId,
            ctx.journal
          ),
        ctx.operationReceipt,
        context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
      )
      return { ok: true, value: { clientMessageId } }
    },
    replay: (_ctx, _outcome, receipt) =>
      receipt?.kind === 'journal-row' ? { clientMessageId } : null
  })
}
