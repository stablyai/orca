// Share mutation admission/planning/publication. Conversation writes need no child lease;
// provider-only effects start their child before admission, sends start through delivery.

import {
  forgetNativeChatPrompt,
  rememberNativeChatPrompt
} from '../../../telemetry/native-chat-prompt-submissions'
import type {
  AgentSessionCancelResult,
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult,
  AgentSessionOptionResult,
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
import { refuseThreadGoalUnsupported, threadGoalPlan } from './structured-agent-session-thread-goal'
import {
  mutateStructuredAgentSession,
  runStructuredAgentSessionMutation,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import {
  openForProviderWrite,
  openForWrite,
  sendPreparation,
  structuredAgentSessionConnectorSendBlock
} from './structured-agent-session-send-preparation'
import {
  cancelPlan,
  sendPlan,
  setOptionPlan,
  type MutationPlan
} from './structured-agent-session-mutation-plans'
import { promptPlan } from './structured-agent-session-prompt-plan'
import { noteBackgroundStopRequested } from '../termination/background-stop-requests'
import { agentSessionMutationAdmitsNow } from './structured-agent-session-mutation-admits-now'
import {
  admitStructuredAgentSessionSend,
  type StructuredSendAdmissionParams
} from '../delivery/structured-agent-session-send-admission'
import { cancelStructuredAgentSessionPrompt } from './structured-agent-session-prompt-cancel'
import { mutateWithChatStop } from './structured-agent-session-chat-stop'
import {
  runWithReadyStructuredAgentSessionOperation,
  runAfterRewindStart
} from './structured-agent-session-ready-operation'

import { openWithReadyStructuredAgentSessionChild } from './structured-agent-session-operation-child'

import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import '../options/structured-agent-session-options-read'
import { recordStructuredAgentSessionOptionIntent } from '../options/structured-agent-session-option-intent'
import { confirmIdleStructuredAgentSessionOption } from '../options/structured-agent-session-idle-option'
import { applyStructuredAgentSessionPermissionPick } from '../options/structured-agent-session-live-permission'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { isSlackExecutionId, slackExecutionMutationRefusal } from './slack-execution-authority'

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
    /** The journal has the message: called as soon as its admission commits. */
    admitted?: () => void
  } & Parameters<typeof sendTellingAdmitted>[2] &
    Pick<
      StructuredSendAdmissionParams,
      'expectedContinuationLaunch' | 'expectedEpoch' | 'admitting'
    >,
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
          const blocked = await structuredAgentSessionConnectorSendBlock(record, (slackRecord) =>
            context.deps.allowsSlackExecutionSend?.(slackRecord, params)
          )
          if (blocked) {
            return blocked
          }
          await params.beforeRun?.()
          if (params.userSend && !params.body.command) {
            rememberNativeChatPrompt(
              ctx.journal,
              params.envelope.clientOperationId,
              ctx.agent,
              caller.userClient,
              caller.telemetryOwnerKey
            )
          }
          try {
            const sent = await sendTellingAdmitted(context.deps, record, params, ctx, () =>
              admitStructuredAgentSessionSend(context, ctx, params)
            )
            if (sent.ok) {
              params.admitted?.()
            } else {
              forgetNativeChatPrompt(ctx.journal, params.envelope.clientOperationId)
            }
            return sent
          } catch (error) {
            const id = params.envelope.clientOperationId
            const submission = await ctx.journal.reads.submission(id)
            const queued = await ctx.journal.queuedMessages.get(id)
            if (!submission && !queued) {
              forgetNativeChatPrompt(ctx.journal, id)
            }
            throw error
          }
        }
      },
      sendPreparation(context, params.envelope, arrival, selection)
    )
  )
}

export function cancelStructuredAgentSessionTurn(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: {
    envelope: AgentSessionMutationEnvelope
    turnId?: string
    scope?: 'background-tasks'
    taskId?: string
    prompt?: { itemId: string; expectedRevision: number }
  }
): Promise<AgentSessionMutationResult<AgentSessionCancelResult>> {
  if (params.scope) {
    const { sessionId } = params.envelope
    noteBackgroundStopRequested(sessionId)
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
        ...(params.taskId === undefined
          ? {
              unlisted: {
                present: () => context.childWorkIncomplete(sessionId),
                stop: () => context.stopAgent(sessionId, { cause: 'evict', resting: true })
              }
            }
          : {})
      }),
      openForProviderWrite(context, params.envelope)
    )
  }
  const plan = cancelPlan(params)
  const { prompt } = params
  const stoppedPrePrompt =
    !prompt && params.turnId === undefined
      ? abortProviderWaitForStop(context, caller, params.envelope, plan)
      : null
  // Only live-turn prompt Cancel reaches chat Stop; it shares the untargeted Stop path.
  const stopped = prompt
    ? { envelope: params.envelope }
    : {
        ...params,
        stoppedPrePrompt: stoppedPrePrompt?.reached === true,
        stoppedSend: stoppedPrePrompt?.handedOver === true
      }
  return mutateWithChatStop(context, caller, stopped, plan, (ctx, stop) =>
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
  envelope: AgentSessionMutationEnvelope,
  plan: MutationPlan<AgentSessionCancelResult>
): { reached: boolean; handedOver: boolean } | null {
  const { store } = context.deps
  if (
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
  return context.acquireAborts.abort(envelope.sessionId, 'stopped while starting')
}

export function respondToStructuredAgentSessionPrompt(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: AgentSessionPromptRequest & { envelope: AgentSessionMutationEnvelope }
): Promise<AgentSessionMutationResult<AgentSessionPromptResult>> {
  if (isSlackExecutionId(params.envelope.sessionId)) {
    return Promise.resolve(slackExecutionMutationRefusal())
  }
  return mutateStructuredAgentSession(
    context,
    caller,
    params.envelope,
    promptPlan(params),
    openForProviderWrite(context, params.envelope)
  )
}

export async function setStructuredAgentSessionOption(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: { envelope: AgentSessionMutationEnvelope; key: string; value: string }
): Promise<AgentSessionMutationResult<AgentSessionOptionResult>> {
  if (isSlackExecutionId(params.envelope.sessionId)) {
    return slackExecutionMutationRefusal()
  }
  const plan = setOptionPlan(params)
  const noChoice =
    caller.readsOptionsWithoutModel === false && params.key === 'model' && params.value === ''
  return mutateStructuredAgentSession(
    context,
    caller,
    params.envelope,
    {
      ...plan,
      conversationWrite: true,
      run: async (ctx) => {
        const picked = await recordStructuredAgentSessionOptionIntent(context.deps, ctx, params, {
          readsWithoutModel: caller.readsOptionsWithoutModel !== false
        })
        if (picked.ok && params.key === 'model' && params.value) {
          context.deps.adapter.noteModelPick?.({ sessionId: ctx.sessionId, fence: ctx.fence })
        }
        if (picked.ok && params.key === AGENT_CHAT_PERMISSION_MODE_OPTION_ID) {
          applyStructuredAgentSessionPermissionPick(context, ctx)
        } else if (picked.ok) {
          const confirming = confirmIdleStructuredAgentSessionOption(context, ctx, params)
          context.trackProviderOperation?.(confirming)
          void confirming.catch((error) => {
            ctx.logger.warn('confirming idle session metadata failed', {
              scope: 'idle-option',
              sessionId: ctx.sessionId,
              error
            })
          })
        }
        return picked
      },
      ...(noChoice
        ? {
            settledOutcome: (value: AgentSessionOptionResult) => ({
              status: 'succeeded' as const,
              sessionId: params.envelope.sessionId,
              optionResult: { version: 1, ...value }
            })
          }
        : {})
    },
    openForWrite(context, params.envelope)
  )
}

export async function changeStructuredAgentSessionThreadGoal(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: { envelope: AgentSessionMutationEnvelope; change: AgentSessionThreadGoalChange }
): Promise<AgentSessionMutationResult<AgentSessionThreadGoalResult>> {
  if (isSlackExecutionId(params.envelope.sessionId)) {
    return slackExecutionMutationRefusal()
  }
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
      beforeAgent: (record) =>
        refuseThreadGoalUnsupported(context.deps.adapter, context.deps.agents, record?.provider)
    }
  )
}
