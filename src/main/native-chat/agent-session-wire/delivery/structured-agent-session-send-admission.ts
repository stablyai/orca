import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { assertUpdateAllowsSend } from '../termination/structured-agent-session-update-admission'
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
import { hostStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-host-current-work'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import {
  type AgentSessionTurnContext,
  type TurnOutcome,
  agentSessionAdmissionWriteRefusal
} from '../operations/structured-agent-session-turns'
import { captureStructuredExecutionOptions } from '../options/structured-agent-session-execution-options'
import { codexSteerNeedsNewTurn } from '../options/structured-agent-session-message-options'
import { queuedCardTurnOptions } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { filterSupportedSwitchOptions } from '../operations/structured-agent-session-provider-handoff'
import { sessionProviderSwitchOwedWorkBlock } from '../operations/structured-agent-session-provider-switch-commit'
import {
  refuseUnsupportedTargetPick,
  resolveAdmittedTargetSelection
} from '../operations/structured-agent-session-target-selection'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  bindLiveBatchTurn,
  unbindLiveBatchTurn
} from '../providers/structured-agent-session-dispatch-input'
import {
  compactionAdmissionBlocked,
  type ConversationCommandAdmissionContext
} from '../operations/structured-conversation-command-admission'

export type StructuredSendAdmissionParams = {
  envelope: { clientOperationId: string; expectedRuntimeFence?: number | null }
  body: AgentJournalMessageItem
  steerIntoTurnItemId?: string
  /** `agent steer`: join only this running turn, keeping the settings it already runs with. */
  liveTurnId?: string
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
  expectedContinuationLaunch?: JournalContinuationLaunch
  expectedEpoch?: string
  /** Asked inside the admission write, right before it commits; a throw refuses the send as itself. */
  admitting?: () => void
}

export type StructuredSendHostParams = Pick<
  StructuredSendAdmissionParams,
  | 'steerIntoTurnItemId'
  | 'liveTurnId'
  | 'expectedContinuationLaunch'
  | 'expectedEpoch'
  | 'admitting'
  | 'failedTurnContinuationOfTurnItemId'
>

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
  // A staged switch waits for the next turn: a live-turn send joins the running one.
  const staged = params.liveTurnId === undefined ? record : undefined
  let { targetSelection, inheritedFromStaged } = resolveAdmittedTargetSelection(params, staged)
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
  // Staged targets inherited by non-composer wakes defer refusal to handover so failSwitch
  // records the typed agentSwitchFailed card and clears the stale staged pick.
  const switchesAgent = structuredAgentSessionSendSwitchesAgent(
    targetSelection?.agent,
    record?.provider
  )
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
  // Never bake the outgoing harness's model/effort onto a send composed for a previous harness.
  const captured =
    staleOptionsAgent || staleSwitchFence || params.liveTurnId !== undefined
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
  // A senderless host opener means Continue in a room. A room post or Send again starts new work.
  const roomOpener =
    !source &&
    isBotGroupMemberSession(ctx.sessionId) &&
    (ctx.resolvedBy.startsWith('bot-group:') || ctx.resolvedBy.startsWith('bot-chat:'))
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
    requested: params.delivery,
    targetAgent: targetSelection?.agent,
    currentAgent: record?.provider
  })
  const host = { store: context.deps.store, sessions: context.sessions }
  // The drain judges this card by its turn options: a same-agent pick's own win over the captured ones.
  const deliveryMode =
    requested === 'steer' &&
    record?.provider === 'codex' &&
    (await codexSteerNeedsNewTurn(
      record,
      queuedCardTurnOptions(
        { options: captured.options, optionsAgent: record.provider, targetSelection },
        true,
        record
      ),
      context.sessions.get(ctx.sessionId)?.child,
      () => hostStructuredAgentSessionCurrentWork(host, ctx.sessionId),
      context.deps.adapter
    ))
      ? 'queue'
      : requested
  // Refuse before invalidating a restart check. Recheck inside the writer if admission changes.
  assertUpdateAllowsSend(context, ctx.sessionId, switchesAgent)
  let refused: { error: unknown } | undefined
  const messageId = params.envelope.clientOperationId
  // Held through handover, so the provider rejects the message rather than opening a new turn.
  bindLiveBatchTurn(ctx.journal, messageId, params.liveTurnId)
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
          ...(params.usageLimitContinuation
            ? { usageLimitContinuation: params.usageLimitContinuation }
            : {}),
          ...(source ? { source } : {}),
          options: captured.options,
          ...(targetSelection ? { targetSelection } : {}),
          ...(params.liveTurnId !== undefined ? { liveTurnOnly: true as const } : {})
        },
        fromPerson,
        fromAgent: !fromPerson && params.body.from !== undefined,
        deliveryMode,
        ...(params.steerIntoTurnItemId ? { steerIntoTurnItemId: params.steerIntoTurnItemId } : {}),
        ...(params.liveTurnId !== undefined ? { liveTurnId: params.liveTurnId } : {}),
        ...(switchOwesWork ? { owesWork: true as const } : {}),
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
          assertUpdateAllowsSend(context, ctx.sessionId, switchesAgent)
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
      unbindLiveBatchTurn(ctx.journal, messageId)
      return { ok: false as const, refusal: result.refusal }
    }
    if (result.kind !== 'admitted') {
      throw new Error('send admission left mail custody unanswered')
    }
    return { ok: true as const, value: result.value }
  } catch (error) {
    if (!ctx.operationReceipt?.isCommitted()) {
      unbindLiveBatchTurn(ctx.journal, messageId)
    }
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
