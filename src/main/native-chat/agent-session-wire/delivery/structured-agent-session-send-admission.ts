import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionSendResult } from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  USER_MESSAGE_SOURCE,
  AGENT_MESSAGE_SOURCE
} from '../../../../shared/agent-session/journal/agent-session-message-source'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  structuredAgentSessionSendDelivery,
  structuredAgentSessionSendSwitchesAgent
} from '../../../../shared/agent-session/requests/structured-agent-session-send-delivery'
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
import { structuredSendFallbackModel } from '../options/structured-agent-session-model-fallback'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  filterSupportedSwitchOptions,
  providerDisplayName,
  queuedPickApprovalRefusal
} from '../operations/structured-agent-session-provider-handoff'
import { hostSupportsTargetAgent } from '../operations/structured-agent-session-provider-switch-commit'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  compactionAdmissionBlocked,
  type ConversationCommandAdmissionContext
} from '../operations/structured-conversation-command-admission'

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
  const switchesAgent = structuredAgentSessionSendSwitchesAgent(
    targetSelection?.agent,
    record?.provider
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
  if (
    switchesAgent &&
    record &&
    targetSelection &&
    !hostSupportsTargetAgent(context.deps, record, targetSelection.agent)
  ) {
    const agent = isTuiAgent(record.provider) ? record.provider : undefined
    const targetAgent = isTuiAgent(targetSelection.agent) ? targetSelection.agent : undefined
    const agentName = tuiAgentDisplayName(record.provider) ?? providerDisplayName(record.provider)
    return {
      ok: false as const,
      refusal: refuse(
        'agent_session_operation_invalid',
        {
          reason: 'pickUnavailable',
          ...(agent ? { agent } : {}),
          ...(targetAgent ? { targetAgent } : {})
        },
        agentSessionFailureSentence(
          agentSessionFailureFact('agentSwitchFailed', {
            agentSwitch: { toAgent: targetSelection.agent, cause: 'unavailable' }
          }),
          'rejection',
          { agentName }
        )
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
  const skipsOptions = Boolean(staleOptionsAgent || staleSwitchFence)
  const chosen = params.selection ?? params.options
  const fallbackModel = skipsOptions
    ? undefined
    : await structuredSendFallbackModel(context.deps, ctx, record, chosen?.model, () =>
        context.now()
      )
  const withFallback = fallbackModel ? { ...chosen, model: fallbackModel } : chosen
  const captured = skipsOptions
    ? { options: undefined }
    : captureStructuredExecutionOptions(
        ctx,
        params.selection ? params.options : withFallback,
        params.selection ? withFallback : undefined
      )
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
  try {
    const commit = await ctx.journal.write(
      {
        kind: 'send-admission',
        input: {
          clientMessageId: params.envelope.clientOperationId,
          body: params.body,
          payloadFingerprint: agentSessionSendBodyFingerprint(ctx.sessionId, params.body),
          fence: ctx.fence,
          handoverRecorded: true,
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
        deliveryMode: structuredAgentSessionSendDelivery({
          requested: params.delivery,
          targetAgent: targetSelection?.agent,
          currentAgent: record?.provider
        }),
        ...(switchesAgent && !queueOnly && record && context.deps.hasOpenDispatch?.(record)
          ? { owesWork: true as const }
          : {}),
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

/** A command runs now only past the composer's command gate; behind work it queues as a card. */
export async function admitStructuredAgentSessionCommandSend(
  context: StructuredAgentSessionMutationContext,
  ctx: SendContext & ConversationCommandAdmissionContext,
  params: StructuredSendAdmissionParams
): Promise<TurnOutcome<AgentSessionSendResult>> {
  const queued = await maybeQueueStructuredAgentSessionSend(context, ctx, params)
  if (queued) {
    return queued
  }
  const record = context.deps.store.getRecord(ctx.sessionId)
  const refusal = record && (await compactionAdmissionBlocked(context, ctx, record))
  return refusal ? { ok: false, refusal } : admitStructuredAgentSessionSend(context, ctx, params)
}
