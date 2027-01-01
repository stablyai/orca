import { isAutopilotBrief } from '#shared/agent-session/requests/autopilot-brief'
import { refuse } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { isBotGroupMemberSession } from '../../../../shared/bots/groups/bot-group'
import { assertChatTakesSend } from '../termination/structured-agent-session-update-admission'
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
import { copyJournalCurrentWorkAuthority } from '../../agent-session-journal/status/journal-observer-read'
import type {
  JournalSendAdmission,
  JournalSendAdmissionResult
} from '../../agent-session-journal/journal-send-admission'
import { captureHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { hostStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-host-current-work'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import {
  type AgentSessionTurnContext,
  type TurnOutcome,
  agentSessionAdmissionWriteRefusal
} from '../operations/structured-agent-session-turns'
import { captureStructuredExecutionOptions } from '../options/structured-agent-session-execution-options'
import { codexSteerDelivery } from '../options/structured-agent-session-message-options'
import { queuedCardTurnOptions } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { filterSupportedSwitchOptions } from '../operations/structured-agent-session-provider-handoff'
import { sessionProviderSwitchOwedWorkBlock } from '../operations/structured-agent-session-provider-switch-commit'
import {
  refuseUnsupportedTargetPick,
  resolveAdmittedTargetSelection
} from '../operations/structured-agent-session-target-selection'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import { callerReadsAgentRefusal } from './structured-agent-session-queued-send-pick'
import {
  compactionAdmissionBlocked,
  type ConversationCommandAdmissionContext
} from '../operations/structured-conversation-command-admission'

type JournalSendParams = Pick<
  JournalSendAdmission,
  | 'steerIntoTurnItemId'
  | 'steerWithRunningTurnOptions'
  | 'expectedContinuationLaunch'
  | 'expectedEpoch'
  | 'queueBehindFailure'
>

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
  continuation?: true
  usageLimitContinuationOfTurnItemId?: string
  failedTurnContinuationOfTurnItemId?: string
  usageLimitContinuation?: { turnItemId: string; resetsAt: number; resetFromSwitch: true }
  /** Asked inside the admission write, right before it commits; a throw refuses the send as itself. */
  admitting?: () => void
} & Pick<StructuredAgentSessionCaller, 'readsAgent'> &
  JournalSendParams

export type StructuredSendHostParams = JournalSendParams &
  Pick<StructuredSendAdmissionParams, 'admitting' | 'failedTurnContinuationOfTurnItemId'>

type SendContext = Pick<
  AgentSessionTurnContext,
  | 'resolvedBy'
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

function changedAutopilotTarget(
  requested: StructuredAgentSessionTargetSelection | undefined,
  admitted: StructuredAgentSessionTargetSelection | undefined,
  staged: unknown,
  stale: boolean
): boolean {
  return Boolean(
    staged ||
    stale ||
    !admitted ||
    admitted.agent !== requested?.agent ||
    !admitted.options?.model ||
    admitted.options.model !== requested?.options?.model
  )
}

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
  const fromPerson = params.userSend === true || params.personsMessage === true
  const fromAgent = !fromPerson && params.body.from !== undefined
  let { targetSelection, inheritedFromStaged } = resolveAdmittedTargetSelection(
    params,
    record,
    () => fromAgent && !!record && context.deps.hasOpenDispatch?.(record) === true
  )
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
  const deviceRefusal = callerReadsAgentRefusal(params, { targetSelection })
  if (deviceRefusal) {
    return { ok: false as const, refusal: deviceRefusal }
  }
  const source = fromPerson
    ? USER_MESSAGE_SOURCE
    : params.body.from
      ? AGENT_MESSAGE_SOURCE
      : undefined
  // A senderless host opener means Continue in a room. A room post or Send again starts new work.
  const inRoom = isBotGroupMemberSession(ctx.sessionId)
  const roomOpener = !source && inRoom && /^bot-(group|chat):/.test(ctx.resolvedBy)
  // A room post has no pick of its own: it follows the saved agent, and handover words a refusal.
  const savedAgent =
    inRoom && (fromPerson || roomOpener) && !params.body.command && record
      ? context.deps.resolveDefaultTargetSelection?.(record)?.agent
      : undefined
  // Refused now, with a reason the composer words, rather than as a card that can never send.
  // Staged targets inherited by non-composer wakes defer refusal to handover so failSwitch
  // records the typed agentSwitchFailed card and clears the stale staged pick.
  const targetAgent = targetSelection?.agent ?? savedAgent
  const switchesAgent = structuredAgentSessionSendSwitchesAgent(targetAgent, record?.provider)
  const pickRefusal =
    switchesAgent && !inheritedFromStaged && record && targetSelection
      ? refuseUnsupportedTargetPick(context.deps, record, targetSelection.agent)
      : null
  if (pickRefusal) {
    return { ok: false as const, refusal: pickRefusal }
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
  // Never let a concurrent pick or a disabled switch redirect a self-contained phase.
  const autopilot = params.targetSelection && isAutopilotBrief(params.body)
  if (
    autopilot &&
    changedAutopilotTarget(
      params.targetSelection,
      targetSelection,
      record?.stagedTargetSelection,
      staleSwitchFence
    )
  ) {
    return {
      ok: false,
      refusal: refuse(
        'agent_session_operation_invalid',
        { reason: 'optionRejected' },
        'The chat selection changed. Review it before restarting Autopilot.'
      )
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
  const session = switchesAgent && !queueOnly ? context.sessions.get(ctx.sessionId) : undefined
  // Queue a cross-agent send when persistent owed work would park handover past turn end.
  const switchOwesWork =
    switchesAgent && !queueOnly && record
      ? session
        ? (await sessionProviderSwitchOwedWorkBlock(context, ctx.sessionId, session)) !== null
        : context.deps.hasOpenDispatch?.(record) === true
      : false
  // Never steer a message meant for a newly selected harness into the old harness's running turn.
  const requested = structuredAgentSessionSendDelivery({
    requested: autopilot ? 'queue-if-active' : params.delivery,
    targetAgent,
    currentAgent: record?.provider
  })
  const host = { store: context.deps.store, sessions: context.sessions }
  // The drain judges this card by its turn options: a same-agent pick's own win over the captured ones.
  const deliveryMode =
    requested === 'steer' && record?.provider === 'codex'
      ? await codexSteerDelivery(
          record,
          queuedCardTurnOptions(
            { options: captured.options, optionsAgent: record.provider, targetSelection },
            true,
            record
          ),
          context.sessions.get(ctx.sessionId)?.child,
          () => hostStructuredAgentSessionCurrentWork(host, ctx.sessionId),
          context.deps,
          params.steerWithRunningTurnOptions
        )
      : requested
  // Refuse before invalidating a restart check. Recheck inside the writer if admission changes.
  assertChatTakesSend(context, ctx.sessionId, switchesAgent)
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
          origin: params.userSend ? 'client' : roomOpener ? undefined : 'host',
          ...(params.usageLimitContinuationOfTurnItemId
            ? { continuesTurnItemId: params.usageLimitContinuationOfTurnItemId }
            : {}),
          ...(params.usageLimitContinuation
            ? { usageLimitContinuation: params.usageLimitContinuation }
            : {}),
          ...(source ? { source } : {}),
          options: captured.options,
          ...(targetSelection ? { targetSelection } : {})
        },
        fromPerson,
        fromAgent,
        deliveryMode,
        ...(params.steerIntoTurnItemId ? { steerIntoTurnItemId: params.steerIntoTurnItemId } : {}),
        ...(params.steerWithRunningTurnOptions ? { steerWithRunningTurnOptions: true } : {}),
        ...(switchOwesWork ? { owesWork: true as const } : {}),
        ...(params.queueBehindFailure ? { queueBehindFailure: true } : {}),
        ...(queueOnly ? { queueOnly: true } : {}),
        ...(!fromPerson && !params.options && !params.selection ? { followsChatModel: true } : {}),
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
          assertChatTakesSend(context, ctx.sessionId, switchesAgent)
          params.admitting?.()
        } catch (error) {
          refused = { error }
          throw error
        }
        return {
          facts: {
            send: copyJournalCurrentWorkAuthority(
              captureHostStructuredAgentSessionWork(host, ctx.sessionId, ctx.journal)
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
