import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionSendResult } from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  USER_MESSAGE_SOURCE,
  AGENT_MESSAGE_SOURCE
} from '../../../../shared/agent-session/journal/agent-session-message-source'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { copyJournalCurrentWorkAuthority } from '../../agent-session-journal/journal-observer-read'
import type {
  JournalContinuationLaunch,
  JournalSendAdmissionResult
} from '../../agent-session-journal/journal-send-admission'
import { captureHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import {
  type AgentSessionTurnContext,
  type TurnOutcome,
  agentSessionAdmissionWriteRefusal
} from '../operations/structured-agent-session-turns'
import { captureStructuredExecutionOptions } from '../options/structured-agent-session-execution-options'
import {
  filterSupportedSwitchOptions,
  queuedPickApprovalRefusal
} from '../operations/structured-agent-session-provider-handoff'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import { recordStructuredAgentSessionDeliveryFailure } from '../startup/structured-agent-session-start-failure-row'
import { structuredAgentSessionFailureWordsContext } from '../operations/structured-agent-session-send-preparation'
import { instructionRecoveryOutcomeUnknown } from '../startup/structured-agent-session-instruction-recovery'
import {
  holdUnsettledStart,
  retryUnsettledStarts
} from './structured-agent-session-input-selection'

export type StructuredSendAdmissionParams = {
  envelope: { clientOperationId: string; expectedRuntimeFence?: number | null }
  body: AgentJournalMessageItem
  delivery?: 'queue-if-active'
  queuedImageCards?: boolean
  options?: Readonly<Record<string, string>>
  selection?: Readonly<Record<string, string>>
  optionsAgent?: StructuredAgentId
  targetSelection?: StructuredAgentSessionTargetSelection
  userSend?: true
  personsMessage?: true
  usageLimitContinuationOfTurnItemId?: string
  failedTurnContinuationOfTurnItemId?: string
  usageLimitContinuation?: { turnItemId: string; resetsAt: number; resetFromSwitch: true }
  expectedContinuationLaunch?: JournalContinuationLaunch
  expectedEpoch?: string
  /** Asked inside the admission write, right before it commits; a throw refuses the send as itself. */
  admitting?: () => void
  retryOfClientMessageId?: string
}

export type StructuredSendHostParams = Pick<
  StructuredSendAdmissionParams,
  | 'expectedContinuationLaunch'
  | 'expectedEpoch'
  | 'admitting'
  | 'failedTurnContinuationOfTurnItemId'
>

type SendContext = Pick<
  AgentSessionTurnContext,
  | 'sessionId'
  | 'logger'
  | 'journal'
  | 'fence'
  | 'operationReceipt'
  | 'agents'
  | 'agent'
  | 'persistedOptions'
  | 'currentWork'
>

/** Capture only live host authority; the writer decides and persists queue or immediate admission. */
export async function admitStructuredAgentSessionSend(
  context: StructuredAgentSessionMutationContext,
  ctx: SendContext,
  params: StructuredSendAdmissionParams,
  queueOnly?: false
): Promise<TurnOutcome<AgentSessionSendResult>>
export async function admitStructuredAgentSessionSend(
  context: StructuredAgentSessionMutationContext,
  ctx: SendContext,
  params: StructuredSendAdmissionParams,
  queueOnly: true
): Promise<TurnOutcome<AgentSessionSendResult> | null>
export async function admitStructuredAgentSessionSend(
  context: StructuredAgentSessionMutationContext,
  ctx: SendContext,
  params: StructuredSendAdmissionParams,
  queueOnly = false
): Promise<TurnOutcome<AgentSessionSendResult> | null> {
  const record = context.deps.store.getRecord?.(ctx.sessionId)
  let targetSelection = params.targetSelection
  if (
    targetSelection &&
    !(context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased())
  ) {
    ctx.logger.warn('dropping send target selection while provider switching is disabled', {
      scope: 'send-target-selection',
      sessionId: ctx.sessionId,
      agent: targetSelection.agent
    })
    targetSelection = undefined
  }
  // Refused now, with a reason the composer words, rather than as a card that can never send.
  const switchesAgent = Boolean(
    targetSelection && record && targetSelection.agent !== record.provider
  )
  const approvalRefusal = switchesAgent
    ? queuedPickApprovalRefusal(targetSelection!.agent, record!)
    : undefined
  if (approvalRefusal) {
    return {
      ok: false as const,
      refusal: refuse(
        'agent_session_operation_invalid',
        { reason: 'pickDropsApprovals' },
        approvalRefusal
      )
    }
  }
  const staleOptionsAgent = Boolean(
    params.optionsAgent && record && params.optionsAgent !== record.provider
  )
  const staleSwitchFence = Boolean(
    record?.providerSwitchedAtFence !== undefined &&
    params.envelope.expectedRuntimeFence !== undefined &&
    params.envelope.expectedRuntimeFence !== null &&
    params.envelope.expectedRuntimeFence < record.providerSwitchedAtFence
  )
  // The card keeps the options it was composed with, as before picks, so turning switching off
  // runs it unchanged. A pick carries its own, kept for its agent; empty means none of the outgoing.
  if (targetSelection && (targetSelection.options || targetSelection.agent !== record?.provider)) {
    targetSelection = {
      ...targetSelection,
      options:
        filterSupportedSwitchOptions(ctx.agents, targetSelection.agent, targetSelection.options) ??
        {}
    }
  }
  // Never bake the outgoing harness's model/effort onto a send composed for a previous harness.
  const captured =
    staleOptionsAgent || staleSwitchFence
      ? { options: undefined }
      : captureStructuredExecutionOptions(ctx, params.options, params.selection)
  if ('refusal' in captured) {
    return { ok: false as const, refusal: captured.refusal }
  }
  const fromPerson = params.userSend === true || params.personsMessage === true
  const source = fromPerson
    ? USER_MESSAGE_SOURCE
    : params.body.from
      ? AGENT_MESSAGE_SOURCE
      : undefined
  let refused: { error: unknown } | undefined
  const settlementFailed = (error: unknown) =>
    ctx.logger.warn('recording an instruction recovery failure did not finish', {
      scope: 'send-admission',
      sessionId: ctx.sessionId,
      error
    })
  try {
    const id = params.envelope.clientOperationId
    const instructionWriterUnresolved =
      !queueOnly &&
      record?.instructionPolicy?.state === 'pending' &&
      !context.startFlights.get(ctx.sessionId) &&
      Boolean((await ctx.journal.reads.input({ kind: 'first-queued' })).submission) &&
      !(await ctx.journal.reads.submission(id))
    if (fromPerson && !queueOnly) {
      await retryUnsettledStarts(ctx.journal, settlementFailed)
    }
    const commit = await ctx.journal.write(
      {
        kind: 'send-admission',
        input: {
          clientMessageId: params.envelope.clientOperationId,
          body: params.body,
          payloadFingerprint: agentSessionSendBodyFingerprint(ctx.sessionId, params.body),
          fence: ctx.fence,
          handoverRecorded: true,
          ...(params.retryOfClientMessageId
            ? { retryOfClientMessageId: params.retryOfClientMessageId }
            : {}),
          origin: params.userSend ? 'client' : 'host',
          ...(params.usageLimitContinuation
            ? { usageLimitContinuation: params.usageLimitContinuation }
            : {}),
          ...(source ? { source } : {}),
          options: captured.options,
          ...(targetSelection ? { targetSelection } : {})
        },
        fromPerson,
        fromAgent: !fromPerson && params.body.from !== undefined,
        // Never steer a message meant for a newly selected harness into the old harness's running turn.
        deliveryMode: switchesAgent || params.delivery === 'queue-if-active' ? 'queue' : 'steer',
        ...(switchesAgent && !queueOnly && record && context.deps.hasOpenDispatch?.(record)
          ? { owesWork: true as const }
          : {}),
        ...(instructionWriterUnresolved ? { instructionWriterUnresolved: true as const } : {}),
        ...(queueOnly ? { queueOnly: true } : {}),
        ...(params.usageLimitContinuationOfTurnItemId !== undefined
          ? { continuationOfTurnItemId: params.usageLimitContinuationOfTurnItemId }
          : params.failedTurnContinuationOfTurnItemId !== undefined
            ? {
                continuationOfTurnItemId: params.failedTurnContinuationOfTurnItemId,
                continuationMode: 'failed-turn' as const
              }
            : {}),
        ...(params.expectedContinuationLaunch
          ? { expectedContinuationLaunch: params.expectedContinuationLaunch }
          : {}),
        ...(params.expectedEpoch !== undefined ? { expectedEpoch: params.expectedEpoch } : {})
      },
      () => {
        try {
          params.admitting?.()
        } catch (error) {
          refused = { error }
          throw error
        }
        return {
          facts: {
            send: copyJournalCurrentWorkAuthority(
              captureHostStructuredAgentSessionWork(
                { store: context.deps.store, sessions: context.sessions },
                ctx.sessionId,
                ctx.journal
              )
            )
          },
          custody: (sender) =>
            context.deps.queuedAgentMessageOwed?.(ctx.sessionId, sender) ?? 'owed',
          ...(ctx.operationReceipt ? { receipt: ctx.operationReceipt } : {})
        }
      }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this named command returns its admission result.
    const result = commit.value as JournalSendAdmissionResult
    if (result.kind === 'immediate') {
      if (!queueOnly) {
        throw new Error('send admission did not accept the message')
      }
      return null
    }
    if (result.kind === 'refused') {
      return { ok: false as const, refusal: result.refusal }
    }
    if (result.kind !== 'admitted') {
      throw new Error('send admission left mail custody unanswered')
    }
    if (
      instructionWriterUnresolved &&
      'submission' in result.value &&
      isQueuedAgentJournalSubmission(result.value.submission)
    ) {
      const settle = holdUnsettledStart(ctx.journal, id, async () => {
        await recordStructuredAgentSessionDeliveryFailure(
          ctx,
          {
            startKey: id,
            cause: {
              failure: agentSessionFailureFact('startFailed', {
                instructionRecovery: 'pending',
                neverReachedAgent: true
              })
            }
          },
          structuredAgentSessionFailureWordsContext(record),
          id
        )
        return (await ctx.journal.reads.submission(id))?.dispatchState === 'rejected'
      })
      try {
        if (await settle()) {
          const submission = await ctx.journal.reads.submission(id)
          if (submission) {
            return { ok: true as const, value: { clientMessageId: id, submission } }
          }
        }
      } catch (error) {
        settlementFailed(error)
      }
      return instructionRecoveryOutcomeUnknown()
    }
    return { ok: true as const, value: result.value }
  } catch (error) {
    if (refused) {
      throw refused.error
    }
    return agentSessionAdmissionWriteRefusal(ctx, error)
  }
}

/** Commands share the queue decision, then execute their own immediate operation. */
export function maybeQueueStructuredAgentSessionSend(
  context: StructuredAgentSessionMutationContext,
  ctx: SendContext,
  params: StructuredSendAdmissionParams
) {
  return admitStructuredAgentSessionSend(context, ctx, params, true)
}
