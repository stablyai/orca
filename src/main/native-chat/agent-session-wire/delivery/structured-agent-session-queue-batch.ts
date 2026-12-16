import type {
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'
import {
  QUEUE_BATCH_BLOCK_COPY,
  type AgentSessionQueueBatch,
  type AgentSessionQueuedMessagesSendAllResult
} from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { refuseUnclassified } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { JournalLiveSelection } from '../../agent-session-journal/journal-automatic-submission'
import type {
  StructuredAgentSessionCaller,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import { captureHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { journalRowReceiptResult } from '../operations/structured-agent-session-mutation-plans'
import { structuredQueueHold } from './structured-agent-session-queued-gate'
import { mutateQueued } from './structured-agent-session-queued-mutations'
import * as queuedPick from './structured-agent-session-queued-send-pick'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'

export function captureQueuedLiveSelection(
  ctx: StructuredAgentSessionMutationContext,
  sessionId: string,
  journal: StructuredAgentSessionHostSession['journal'],
  stopping: boolean,
  provider: string | undefined
): JournalLiveSelection {
  const { sessions } = ctx
  const child = sessions.get(sessionId)?.child
  return {
    authority: captureHostStructuredAgentSessionWork(
      { store: ctx.deps.store, sessions },
      sessionId,
      journal
    ),
    child: child
      ? {
          fence: child.fence,
          acquisitionGeneration: child.generation,
          ready: child.phase === 'ready',
          closing: !!child.close,
          stopping
        }
      : null,
    steering:
      provider !== 'codex'
        ? { kind: 'other' }
        : child
          ? (ctx.deps.adapter.captureMessageSteeringInputs?.({
              sessionId,
              fence: child.fence,
              acquisitionGeneration: child.generation
            }) ?? { kind: 'codex-unavailable' })
          : { kind: 'codex-unavailable' }
  }
}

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
      const stopping = await context.readStopping(ctx.sessionId)
      if (stopping) {
        return invalid(QUEUE_BATCH_BLOCK_COPY.stopping)
      }
      if (!context.sessions.get(ctx.sessionId)?.child && (await keptAgentPending(ctx.sessionId))) {
        return invalid(
          batch.liveTurnId === undefined
            ? QUEUE_BATCH_BLOCK_COPY.working
            : QUEUE_BATCH_BLOCK_COPY.unavailable
        )
      }
      const picksApply =
        context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
      if (batch.liveTurnId === undefined && picksApply && batch.messageIds.length > 0) {
        const record = context.deps.store.getRecord(ctx.sessionId)
        const first = await Promise.resolve(ctx.journal.queuedMessages.get(batch.messageIds[0]!))
        if (
          first &&
          (first.state === 'waiting' || first.state === 'returned') &&
          queuedPick.queuedCardPicksOtherAgent(context, record, first)
        ) {
          const work = await contextStructuredAgentSessionCurrentWork(ctx)
          if (structuredQueueHold({ record, work }) === null) {
            const refusal = await queuedPick.queuedSendAllPickRefusal(
              context,
              caller,
              ctx.sessionId,
              first
            )
            if (refusal) {
              return { ok: false, refusal }
            }
          }
        }
      }
      await ctx.journal.appendQueueBatch(
        batch,
        clientMessageId,
        ctx.fence,
        () => {
          if (batch.liveTurnId === undefined) {
            return {
              send: captureHostStructuredAgentSessionWork(
                { store: context.deps.store, sessions: context.sessions },
                ctx.sessionId,
                ctx.journal
              )
            }
          }
          const { authority, ...live } = captureQueuedLiveSelection(
            context,
            ctx.sessionId,
            ctx.journal,
            stopping,
            context.deps.store.getRecord(ctx.sessionId)?.provider
          )
          return { send: authority, live }
        },
        ctx.operationReceipt,
        picksApply
      )
      return { ok: true, value: { clientMessageId } }
    },
    replay: (_ctx, _outcome, receipt) =>
      receipt?.kind === 'journal-row' ? { clientMessageId } : null
  })
}
