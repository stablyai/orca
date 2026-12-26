// Share mutation admission/planning/publication. Conversation writes need no child lease;
// provider-only effects start their child before admission, sends start through delivery.

import { moving } from '../host/structured-agent-session-account-move-transition'
import { rememberNativeChatPrompt } from '../../../telemetry/native-chat-prompt-submissions'
import type {
  AgentSessionCancelResult,
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult,
  AgentSessionPromptResult,
  AgentSessionSendResult
} from '../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { sendTellingAdmitted } from './structured-agent-session-message-admitted'
import type {
  AgentSessionThreadGoalChange,
  AgentSessionThreadGoalResult
} from '../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import type { AgentSessionPromptRequest } from './structured-agent-session-turns-prompt'
import { prepareThreadGoalAgent, threadGoalPlan } from './structured-agent-session-thread-goal'
import {
  mutateStructuredAgentSession,
  runStructuredAgentSessionMutation,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import {
  openForProviderWrite,
  sendPreparation,
  beforeSend,
  finishHostSend,
  type HostAccountOptions
} from './structured-agent-session-send-preparation'
import {
  cancelPlan,
  type CancelRequest,
  sendPlan,
  type MutationPlan
} from './structured-agent-session-mutation-plans'
import { promptPlan } from './structured-agent-session-prompt-plan'
import { noteBackgroundStopRequested } from '../termination/background-stop-requests'
import { agentSessionMutationAdmitsNow } from './structured-agent-session-mutation-admits-now'
import {
  admitStructuredAgentSessionCommandSend,
  admitStructuredAgentSessionSend
} from '../delivery/structured-agent-session-send-admission'
import { cancelStructuredAgentSessionPrompt } from './structured-agent-session-prompt-cancel'
import { mutateWithChatStop, type ChatStopSurface } from './structured-agent-session-chat-stop'
import {
  runWithReadyStructuredAgentSessionOperation,
  runAfterRewindStart
} from './structured-agent-session-ready-operation'

import { openWithReadyStructuredAgentSessionChild } from './structured-agent-session-operation-child'

import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'

export function sendStructuredAgentSessionTurn(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: {
    envelope: AgentSessionMutationEnvelope
    body: AgentJournalMessageItem
    retryUnknown?: true
    delivery?: 'queue-if-active'
    queuedImageCards?: boolean
    options?: Readonly<Record<string, string>>
    selection?: Readonly<Record<string, string>>
    /** Client send RPCs set origin=client for recovery; host mail/continuations/launch sends omit it. */
    userSend?: true
    /** Host-origin personal text, including launch prompts; other agents carry from instead. */
    personsMessage?: true

    beforeRun?: () => void | Promise<void>
  } & HostAccountOptions &
    Parameters<typeof sendTellingAdmitted>[2],
  arrival?: Parameters<typeof sendPreparation>[2]
): Promise<AgentSessionMutationResult<AgentSessionSendResult>> {
  const plan = sendPlan(params)
  return runAfterRewindStart(context, caller.callerKey, params.envelope, plan, (selection) =>
    runStructuredAgentSessionMutation(
      context,
      caller,
      params.envelope,
      {
        ...plan,
        run: async (ctx) => {
          const record = context.deps.store.getRecord(ctx.sessionId)
          const blocked = await beforeSend(context, record, params, caller.callerKey)
          if (blocked) {
            return blocked
          }
          if (params.userSend && !params.body.command) {
            rememberNativeChatPrompt(
              ctx.journal,
              params.envelope.clientOperationId,
              ctx.agent,
              caller.userClient,
              caller.telemetryOwnerKey
            )
          }
          const admission = { ...params, readsAgent: caller.readsAgent }
          return finishHostSend(context, ctx, params, () =>
            sendTellingAdmitted(context.deps, record, params, ctx, () =>
              params.body.command
                ? admitStructuredAgentSessionCommandSend(context, ctx, admission)
                : admitStructuredAgentSessionSend(context, ctx, admission)
            )
          )
        }
      },
      sendPreparation(context, params.envelope, arrival, selection)
    )
  )
}

export function cancelStructuredAgentSessionTurn(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: CancelRequest,
  surface: ChatStopSurface = {}
): Promise<AgentSessionMutationResult<AgentSessionCancelResult>> {
  if (params.scope) {
    const { sessionId } = params.envelope
    noteBackgroundStopRequested(sessionId)
    const stopAll = () =>
      context.stopAgent(sessionId, { cause: 'evict', evictedBy: 'stop-all', resting: true })
    return mutateStructuredAgentSession(
      context,
      caller,
      params.envelope,
      cancelPlan({
        ...params,
        childWork: () => context.readChildWork(sessionId),
        acknowledgeStops: (evidence) => context.publishChildWork(sessionId, evidence),
        captureStops: (targets) =>
          context.captureChildWorkStops(
            sessionId,
            targets.map((target) => target.providerId)
          ),
        // At rest, Stop all can end unlisted work with its agent.
        ...(params.commandsOnly
          ? { commandContext: context }
          : params.taskId === undefined
            ? {
                unlisted: { present: () => context.childWorkIncomplete(sessionId), stop: stopAll }
              }
            : {})
      }),
      openForProviderWrite(context, params.envelope)
    )
  }
  const plan = cancelPlan(params)
  const { prompt } = params
  const stoppedPrePrompt = abortProviderWaitForStop(context, caller, params, plan)
  // Only live-turn prompt Cancel reaches chat Stop; it shares the untargeted Stop path.
  const stopped = prompt
    ? { envelope: params.envelope }
    : {
        ...params,
        stoppedPrePrompt: stoppedPrePrompt?.reached === true,
        stoppedSend: stoppedPrePrompt?.handedOver === true
      }
  return mutateWithChatStop(context, caller, { ...stopped, surface }, plan, (ctx, stop) =>
    prompt
      ? cancelStructuredAgentSessionPrompt(
          ctx,
          { ...(params.turnId !== undefined ? { turnId: params.turnId } : {}), prompt },
          { stop, interrupt: () => plan.run(ctx) }
        )
      : stop().then(({ outcome }) => outcome)
  )
}

/** Abort unnamed Stop’s startup waits immediately; named stale turns must leave newer starts alone. */
function abortProviderWaitForStop(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  { envelope, turnId, prompt }: Parameters<typeof cancelStructuredAgentSessionTurn>[2],
  plan: MutationPlan<AgentSessionCancelResult>
): { reached: boolean; handedOver: boolean } | null {
  const { store } = context.deps
  const journal = context.sessions.get(envelope.sessionId)?.journal
  const move = journal && moving.get(journal)
  if (
    (turnId !== undefined && move?.turn?.turnId !== turnId) ||
    (prompt && move?.turn?.promptRevisions.get(prompt.itemId) !== prompt.expectedRevision) ||
    !agentSessionMutationAdmitsNow({
      store,
      callerKey: caller.callerKey,
      envelope,
      plan,
      now: context.now
    })
  ) {
    return null
  }
  move?.cancel.abort()
  if (prompt) {
    // The move can settle this exact card before Cancel gets the lane.
    plan.conversationWrite = true
    return null
  }
  return turnId === undefined
    ? context.acquireAborts.abort(envelope.sessionId, 'stopped while starting')
    : null
}

export function respondToStructuredAgentSessionPrompt(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: AgentSessionPromptRequest & { envelope: AgentSessionMutationEnvelope }
): Promise<AgentSessionMutationResult<AgentSessionPromptResult>> {
  return mutateStructuredAgentSession(
    context,
    caller,
    params.envelope,
    promptPlan(params),
    openForProviderWrite(context, params.envelope)
  )
}

export async function changeStructuredAgentSessionThreadGoal(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: { envelope: AgentSessionMutationEnvelope; change: AgentSessionThreadGoalChange }
): Promise<AgentSessionMutationResult<AgentSessionThreadGoalResult>> {
  const plan = threadGoalPlan(params)
  return runWithReadyStructuredAgentSessionOperation(
    context,
    caller.callerKey,
    params.envelope,
    plan,
    (selection) =>
      runStructuredAgentSessionMutation(
        context,
        caller,
        params.envelope,
        threadGoalPlan({ ...params, signal: selection.signal }),
        openWithReadyStructuredAgentSessionChild(context, params.envelope, selection)
      ),
    {
      goal: true,
      beforeAgent: (record) => prepareThreadGoalAgent(context, params, record?.provider)
    }
  )
}
