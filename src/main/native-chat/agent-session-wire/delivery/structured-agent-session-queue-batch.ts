import {
  canRequeue,
  requeuedCard
} from '../../agent-session-journal/queued-messages/queued-message-table'
import {
  QueuedMessageAdmissionUnavailableError,
  QueuedMessageNotOwedError
} from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isTeammatesMessage } from '#shared/agent-session/journal/agent-journal-typed-by'
import { settleRefusedQueuedCard } from './structured-agent-session-queued-mail'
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
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { JournalBatchAuthority } from '../../agent-session-journal/journal-domain-queue-batch'
import type { JournalAutomaticSelection } from '../../agent-session-journal/journal-automatic-submission'
import type {
  StructuredAgentSessionCaller,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import { captureHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import {
  bindLiveBatchTurn,
  unbindLiveBatchTurn
} from '../providers/structured-agent-session-dispatch-input'
import { openForWrite } from '../operations/structured-agent-session-send-preparation'
import { assertChatTakesSend } from '../termination/structured-agent-session-update-admission'
import { refusingNewerOrcaJournal } from '../../agent-session-journal/replay/journal-open-failure'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from '../operations/structured-agent-session-mutation-context'
import {
  submissionOrDraftReceipt,
  type MutationPlan
} from '../operations/structured-agent-session-mutation-plans'
import { captureCodexSteeringInputs } from '../options/structured-agent-session-message-options'
import { structuredQueueHold, usageLimitRefusal } from './structured-agent-session-queued-gate'
import * as queuedPick from './structured-agent-session-queued-send-pick'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'

export function captureQueuedLiveSelection(
  ctx: StructuredAgentSessionMutationContext,
  sessionId: string,
  journal: StructuredAgentSessionHostSession['journal'],
  stopping: boolean,
  record: AgentSessionRecord | null | undefined
): Pick<JournalAutomaticSelection, 'authority' | 'child' | 'steering'> {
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
      record?.provider !== 'codex'
        ? { kind: 'other' }
        : child
          ? captureCodexSteeringInputs(ctx.deps, record, child)
          : { kind: 'codex-unavailable' }
  }
}

function invalid(message: string) {
  return {
    ok: false as const,
    refusal: refuseUnclassified('agent_session_operation_invalid', message)
  }
}

type TeammateCard = { messageId: string; body: AgentJournalMessageItem }

/** A teammate's message in a batch was refused as the batch was about to be stored. */
class TeammateCardRefusedError extends Error {
  constructor(
    readonly messageId: string,
    readonly reason: unknown
  ) {
    super(`queued message ${messageId} may not run`, { cause: reason })
  }
}

/** Runs in the store step, with nothing between the answer and the write. */
function assertTeammatesMayRun(
  { deps }: StructuredAgentSessionMutationContext,
  sessionId: string,
  cards: readonly TeammateCard[]
): void {
  for (const { messageId, body } of cards) {
    try {
      deps.assertQueuedMessageAllowed?.(sessionId, messageId, body.typedBy)
    } catch (error) {
      throw new TeammateCardRefusedError(messageId, error)
    }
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
  const plan: MutationPlan<AgentSessionQueuedMessagesSendAllResult> = {
    method: 'agentSession.queuedMessagesSendAll',
    fields: { batch },
    conversationWrite: true,
    commandReceipt: submissionOrDraftReceipt(clientMessageId),
    run: async (ctx) => {
      const stopping = await context.readStopping(ctx.sessionId)
      if (stopping) {
        return invalid(QUEUE_BATCH_BLOCK_COPY.stopping)
      }
      if (!context.sessions.get(ctx.sessionId)?.child) {
        if (batch.liveTurnId !== undefined) {
          return invalid(QUEUE_BATCH_BLOCK_COPY.unavailable)
        }
        if (await keptAgentPending(ctx.sessionId)) {
          return invalid(QUEUE_BATCH_BLOCK_COPY.working)
        }
      }
      const picksApply =
        context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
      let switchesAgent = false
      if (batch.liveTurnId === undefined && picksApply && batch.messageIds.length > 0) {
        const record = context.deps.store.getRecord(ctx.sessionId)
        const row = await Promise.resolve(ctx.journal.queuedMessages.get(batch.messageIds[0]!))
        const first =
          row && record && canRequeue(row)
            ? requeuedCard(row, {
                agent: record.provider,
                chatModel: record.options?.model,
                staged: record.stagedTargetSelection
              })
            : row
        if (
          first &&
          (first.state === 'waiting' || first.state === 'returned') &&
          queuedPick.queuedCardPicksOtherAgent(record, first, picksApply)
        ) {
          switchesAgent = true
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
      const limited = switchesAgent
        ? null
        : await usageLimitRefusal(context, ctx, context.deps.store.getRecord(ctx.sessionId))
      if (limited) {
        return limited
      }
      bindLiveBatchTurn(ctx.journal, clientMessageId, batch.liveTurnId)
      try {
        const append = (teammates?: readonly TeammateCard[]) =>
          ctx.journal.appendQueueBatch(
            batch,
            clientMessageId,
            ctx.fence,
            (): JournalBatchAuthority => {
              assertTeammatesMayRun(context, ctx.sessionId, teammates ?? [])
              assertChatTakesSend(context, ctx.sessionId, switchesAgent)
              if (batch.liveTurnId === undefined) {
                return captureHostStructuredAgentSessionWork(
                  { store: context.deps.store, sessions: context.sessions },
                  ctx.sessionId,
                  ctx.journal
                )
              }
              const { authority, ...live } = captureQueuedLiveSelection(
                context,
                ctx.sessionId,
                ctx.journal,
                stopping,
                context.deps.store.getRecord(ctx.sessionId)
              )
              return { ...authority, live }
            },
            ctx.operationReceipt,
            picksApply,
            teammates !== undefined
          )
        try {
          await append()
        } catch (error) {
          // Only a batch with a teammate's message stops here, and only theirs are asked about.
          if (!(error instanceof QueuedMessageNotOwedError)) {
            throw error
          }
          const cards = await ctx.journal.queuedMessages.list()
          await append(
            cards.filter(
              ({ messageId, body }) =>
                batch.messageIds.includes(messageId) && isTeammatesMessage(body.typedBy)
            )
          )
        }
      } catch (error) {
        if (batch.liveTurnId !== undefined && !ctx.operationReceipt?.isCommitted()) {
          unbindLiveBatchTurn(ctx.journal, clientMessageId)
        }
        if (!(error instanceof TeammateCardRefusedError)) {
          throw error
        }
        // Can't be read now: everything stays as it is. Its author lost the chat: it is taken back.
        if (error.reason instanceof QueuedMessageAdmissionUnavailableError) {
          return invalid(QUEUE_BATCH_BLOCK_COPY.unavailable)
        }
        await settleRefusedQueuedCard(ctx.journal.queuedMessages, error.messageId, error.reason)
        return invalid(QUEUE_BATCH_BLOCK_COPY.changed)
      }
      bindLiveBatchTurn(ctx.journal, clientMessageId, batch.liveTurnId, true)
      return { ok: true, value: { clientMessageId } }
    },
    replay: (_ctx, _outcome, receipt) =>
      receipt?.kind === 'journal-row' || receipt?.kind === 'queued-draft'
        ? { clientMessageId }
        : null
  }
  const open = openForWrite(context, envelope)
  return mutateStructuredAgentSession(
    context,
    caller,
    envelope,
    { ...plan, run: (ctx) => refusingNewerOrcaJournal(plan.run(ctx)) },
    async (decision) => {
      if (
        decision === 'admit' &&
        batch.liveTurnId !== undefined &&
        !context.sessions.get(envelope.sessionId)?.child
      ) {
        return invalid(QUEUE_BATCH_BLOCK_COPY.unavailable)
      }
      return open()
    }
  )
}
