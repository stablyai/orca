import {
  refuse,
  type AgentSessionWireRefusal
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionRefusalReason } from '../../../../shared/agent-session/failures/agent-session-refusal-details'
import type {
  AgentJournalCursor,
  AgentJournalItemIdentity
} from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalThreadGoalSource } from '../../agent-session-journal/projection/journal-thread-goal-source'
import type { AgentSessionMutationEnvelope } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionOptionsResult } from '../../../../shared/agent-session/options/protocol/agent-session-options-result'
import { getAgentSessionAttachmentStore } from '../../agent-session-attachments/agent-session-attachment-store-registry'
import { formatNativeChatFileReference } from '#shared/native-chat/input/composer/agent-image-paste'
import {
  AGENT_SESSION_THREAD_GOAL_OBJECTIVE_MAX_LENGTH as INLINE_LIMIT,
  type AgentSessionThreadGoalChange,
  type AgentSessionThreadGoalResult
} from '../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import type { StructuredAgentRegistry } from '../providers/structured-agent-registry'
import type { MutationPlan } from './structured-agent-session-mutation-plans'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import { assertUpdateAllowsSend } from '../termination/structured-agent-session-update-admission'
import {
  agentSessionAttachmentExpiredRefusal,
  type AgentSessionTurnContext,
  type TurnOutcome
} from './structured-agent-session-turns'
import { isAgentSessionAttachmentExpiredError } from '../../agent-session-attachments/agent-session-attachment-claims'
import { captureStructuredExecutionOptions } from '../options/structured-agent-session-execution-options'
import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import { readContextStructuredAgentSessionTurnScope } from '../observations/structured-agent-session-read-work'

function refused(
  reason: AgentSessionRefusalReason<'agent_session_operation_invalid'>,
  message: string
): { ok: false; refusal: AgentSessionWireRefusal } {
  return { ok: false, refusal: refuse('agent_session_operation_invalid', { reason }, message) }
}

const goalsUnsupported = () =>
  refused('goalsUnsupported', 'Goals are unavailable for this chat session.')

export function refuseThreadGoalUnsupported(
  adapter: Pick<StructuredAgentSessionAdapter, 'changeThreadGoal'>,
  agents: Pick<StructuredAgentRegistry, 'capabilities'>,
  agent: string | undefined
): { ok: false; refusal: AgentSessionWireRefusal } | null {
  return adapter.changeThreadGoal && agent && agents.capabilities(agent)?.threadGoal
    ? null
    : goalsUnsupported()
}

function startsGoalWork(change: AgentSessionThreadGoalChange): boolean {
  return change.kind === 'set' || (change.kind === 'status' && change.status === 'active')
}

export function prepareThreadGoalAgent(
  context: StructuredAgentSessionMutationContext,
  params: { envelope: AgentSessionMutationEnvelope; change: AgentSessionThreadGoalChange },
  agent: string | undefined
) {
  if (startsGoalWork(params.change)) {
    assertUpdateAllowsSend(context, params.envelope.sessionId, false)
  }
  return refuseThreadGoalUnsupported(context.deps.adapter, context.deps.agents, agent)
}

/** Operation identity makes replay upsert the same objective row. */
function objectiveIdentity(clientOperationId: string): AgentJournalItemIdentity {
  return { provider: 'orca', clientMessageId: `thread-goal:${clientOperationId}` }
}

function exceedsInlineLimit(text: string): boolean {
  if (text.length <= INLINE_LIMIT) {
    return false
  }
  // Only the first limit + 1 code points matter, even for a large paste.
  let count = 0
  for (const _char of text) {
    if (++count > INLINE_LIMIT) {
      return true
    }
  }
  return false
}

export async function performThreadGoalChange(
  ctx: AgentSessionTurnContext,
  input: { clientOperationId: string; change: AgentSessionThreadGoalChange; signal?: AbortSignal }
): Promise<TurnOutcome<AgentSessionThreadGoalResult>> {
  if (
    !ctx.adapter.changeThreadGoal ||
    refuseThreadGoalUnsupported(ctx.adapter, ctx.agents, ctx.agent)
  ) {
    return goalsUnsupported()
  }
  const { change } = input
  const captured = startsGoalWork(change)
    ? captureStructuredExecutionOptions({
        ...ctx,
        persistedOptions: Object.fromEntries(
          Object.entries(ctx.persistedOptions ?? {}).filter(
            ([key]) => key === 'model' || key === 'effort'
          )
        )
      })
    : { options: undefined }
  if ('refusal' in captured) {
    return { ok: false, refusal: captured.refusal }
  }
  const identity = objectiveIdentity(input.clientOperationId)
  let replacesGoal = false
  let reference: string | undefined
  if (change.kind === 'set') {
    // Read before the objective message lands; it is not a goal transition.
    replacesGoal = (await ctx.journal.reads.threadGoalSource()).goal !== null
  }
  try {
    // Journal first: active goals start work immediately, which must follow the objective in the transcript.
    throwIfSignalAborted(input.signal)
    if (change.kind === 'set') {
      try {
        if (exceedsInlineLimit(change.objective)) {
          if (ctx.agent !== 'codex') {
            return refused('requestMalformed', 'The goal exceeds the inline objective limit.')
          }
          const store = getAgentSessionAttachmentStore()
          if (!store) {
            return refused(
              'journalWriteFailed',
              'Cannot save a long goal without chat attachments.'
            )
          }
          let path: string
          try {
            path = await store.storeFile('goal-objective.md', Buffer.from(change.objective))
          } catch (error) {
            ctx.logger.warn('saving a long goal failed', {
              scope: 'goal-attachment',
              sessionId: ctx.sessionId,
              error
            })
            return refused('journalWriteFailed', 'Could not save the full goal. Try again.')
          }
          reference = `Read and follow the complete objective in ${formatNativeChatFileReference(path)}`
          if (exceedsInlineLimit(reference)) {
            return refused('journalWriteFailed', 'The goal attachment path is too long.')
          }
          throwIfSignalAborted(input.signal)
        }
        // Claim the file with the goal so the attachment sweep keeps it for this chat.
        await ctx.journal.appendClaimingAttachments(
          identity,
          {
            kind: 'message',
            role: 'user',
            blocks: [
              {
                type: 'text',
                text: reference ? `${change.objective}\n\n${reference}` : change.objective
              }
            ],
            sentAs: 'goal'
          },
          { fence: ctx.fence, turnScope: await readContextStructuredAgentSessionTurnScope(ctx) }
        )
      } catch (error) {
        if (isAgentSessionAttachmentExpiredError(error)) {
          return agentSessionAttachmentExpiredRefusal(error)
        }
        throw error
      }
    }
    // A host resume joins its continue's running turn; a rejected or stopped continue left none.
    if (
      change.kind === 'status' &&
      change.onlyFrom &&
      (await ctx.journal.reads.runningTurn({ root: true })) === null
    ) {
      return refused('providerRejected', 'No running turn for the goal to join.')
    }
    const withdrawObjective = async (): Promise<void> => {
      if (change.kind === 'set') {
        await ctx.journal.withdrawGoalObjective(identity, { fence: ctx.fence })
      }
    }
    try {
      throwIfSignalAborted(input.signal)
    } catch (error) {
      await withdrawObjective()
      throw error
    }
    // A lost response cannot prove non-application; retain the objective for provider reconciliation.
    const result = await ctx.adapter.changeThreadGoal({
      sessionId: ctx.sessionId,
      fence: ctx.fence,
      change: reference ? { kind: 'set', objective: reference } : change,
      replacesGoal,
      executionOptions: captured.options,
      signal: input.signal
    })
    if (!result.ok) {
      await withdrawObjective()
      return refused(result.goalsDisabled ? 'goalsDisabled' : 'providerRejected', result.rejected)
    }
    return { ok: true, value: { change: change.kind } }
  } finally {
    if (change.kind === 'set') {
      // Unknown application retains protection; a closed handle has already lost its delete permission.
      await ctx.journal.keepGoalAttachments(identity).catch(() => {})
    }
  }
}

export function threadGoalPlan(params: {
  envelope: AgentSessionMutationEnvelope
  change: AgentSessionThreadGoalChange
  signal?: AbortSignal
}): MutationPlan<AgentSessionThreadGoalResult> {
  const value: AgentSessionThreadGoalResult = { change: params.change.kind }
  return {
    method: 'agentSession.threadGoal',
    fields: { change: params.change },
    run: (ctx) =>
      performThreadGoalChange(ctx, {
        clientOperationId: params.envelope.clientOperationId,
        change: params.change,
        signal: params.signal
      }),
    // Current state cannot identify an old operation after a later user action changed the goal.
    replay: (_ctx, outcome) => (outcome.status === 'succeeded' ? value : null)
  }
}

/** Report host-changeable goals separately from goals only the agent’s /goal can change. */
export function structuredAgentSessionThreadGoalReport(
  hostChangesGoal: boolean,
  source: Pick<JournalThreadGoalSource, 'goal' | 'ownerFence'>,
  scope: { contextFloor?: AgentJournalCursor; afterFence?: number }
): Pick<AgentSessionOptionsResult, 'threadGoal' | 'reportedThreadGoal'> {
  const { afterFence, ...contextFloor } = scope
  const current =
    afterFence !== undefined && source.ownerFence !== undefined && source.ownerFence <= afterFence
      ? null
      : source.goal
  if (hostChangesGoal) {
    return { threadGoal: { current, ...contextFloor } }
  }
  // Sent without a goal too, so a goal the agent sets mid-turn shows from its first journal row.
  return { reportedThreadGoal: { current, ...contextFloor } }
}
