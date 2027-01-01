// Targeted Stops commit a fixed target/result before effects, without a whole-agent Stop event.
// Provider uncertainty becomes a note; retries answer the receipt without retargeting.

import { agentChildWorkStopTargets } from '#shared/agent-status/child-work/agent-child-work-stop-targets'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionCancelResult } from '#shared/agent-session/agent-session-wire'
import { validatePendingPrompt } from './structured-agent-session-prompt-state'
import { refuseUnlessWriterAdmitted } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { isPrimaryCommandRoster } from '#shared/agent-session/view/structured-session-background-tasks-view'
import type { CancelRequest } from './structured-agent-session-mutation-plans'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import { acceptStopTarget, stopFailedRefusal } from './structured-agent-session-stop-acceptance'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  noteStructuredAgentSessionStopUnconfirmed,
  writeStructuredAgentSessionStopNote
} from '../termination/structured-agent-session-stop-unconfirmed-note'
import { isMainAgentWorking, performCancel } from './structured-agent-session-turns-cancel'
import {
  stopStructuredAgentSessionBackgroundWork,
  type StructuredAgentSessionBackgroundStopInput
} from '../termination/structured-agent-session-background-stop'
import type { AgentSessionTurnContext, TurnOutcome } from './structured-agent-session-turns'

export async function runTargetedCancel(
  ctx: AgentSessionTurnContext,
  params: CancelRequest &
    StructuredAgentSessionBackgroundStopInput & {
      clientOperationId: string
      commandContext?: StructuredAgentSessionMutationContext
    }
): Promise<TurnOutcome<AgentSessionCancelResult>> {
  if (params.goalStopRecoveryId) {
    if (ctx.agent !== 'gajae-code' || params.envelope.expectedRuntimeFence !== ctx.fence) {
      return { ok: false, refusal: stopFailedRefusal(ctx) }
    }
    const { cancelled } = await ctx.adapter.cancelTurn({
      sessionId: ctx.sessionId,
      fence: ctx.fence,
      goalStopRecovery: {
        id: params.goalStopRecoveryId,
        holdSends: async () => {
          await ctx.journal.acceptStop({
            fence: ctx.fence,
            liveTurnId: null,
            event: { reason: 'user-stop', caller: ctx.resolvedBy }
          })
        }
      }
    })
    return cancelled
      ? { ok: true, value: { cancelled } }
      : { ok: false, refusal: stopFailedRefusal(ctx) }
  }
  if (params.scope) {
    const named = params.turnId !== undefined ? { turnId: params.turnId } : {}
    const owner = params.commandContext?.sessions.get(ctx.sessionId)?.child
    const commandsCurrent = (views: ReturnType<NonNullable<typeof params.childWork>>) => {
      const host = params.commandContext
      const fence = params.envelope.expectedRuntimeFence
      if (!host || !owner || !fence || fence !== ctx.fence || ctx.agent !== 'codex') {
        return false
      }
      const session = host.sessions.get(ctx.sessionId)
      const record = host.deps.store.selectWritableRecord(ctx.sessionId)
      const stops = ctx.adapter.backgroundTaskStops?.(ctx.sessionId)
      return (
        session?.child === owner &&
        owner.phase === 'ready' &&
        !owner.close &&
        owner.fence === fence &&
        session.params.provider === 'codex' &&
        record.kind === 'writable' &&
        record.record.provider === 'codex' &&
        record.record.lease.runtimeFence === fence &&
        !refuseUnlessWriterAdmitted(record.record.lease) &&
        stops?.supportsTaskStop &&
        stops.supportsStopAll &&
        isPrimaryCommandRoster(views?.filter((child) => child.membership !== 'settled'))
      )
    }
    if (params.commandsOnly && !(await atRest(ctx))) {
      return { ok: false, refusal: stopFailedRefusal(ctx) }
    }
    const children = params.childWork?.()
    if (params.commandsOnly && !commandsCurrent(children)) {
      return { ok: false, refusal: stopFailedRefusal(ctx) }
    }
    const targets = agentChildWorkStopTargets(children, params.taskId)
    const capturedStops = params.captureStops?.(targets)
    const complete = () => {
      try {
        return capturedStops?.completeCommands() === true
      } catch {
        // An unreadable handle index must never authorize an untargeted Stop.
        return false
      }
    }
    if (params.commandsOnly && !complete()) {
      return { ok: false, refusal: stopFailedRefusal(ctx) }
    }
    const unreadable = params.childWork !== undefined && children === undefined
    const initialUnlisted = params.unlisted?.present() ?? false
    if (targets.length === 0 && !unreadable && !(initialUnlisted && (await atRest(ctx)))) {
      return { ok: true, value: { ...named, cancelled: false } }
    }
    const accepted = await acceptStopTarget(ctx)
    if (!accepted.ok) {
      return accepted
    }
    if (
      params.commandsOnly &&
      (!(await atRest(ctx)) || !commandsCurrent(params.childWork?.()) || !complete())
    ) {
      await noteBackgroundStopFailed(ctx, params.clientOperationId, 'all')
      return { ok: true, value: { ...named, cancelled: false } }
    }
    const cancelled = await stopCapturedBackgroundTasks(ctx, {
      operationId: params.clientOperationId,
      commandsOnly: params.commandsOnly,
      work: {
        targets,
        ...(capturedStops ? { targetCurrent: capturedStops.current } : {}),
        ...(unreadable ? { unreadable: true as const } : {}),
        acknowledgeStops: (evidence) => {
          capturedStops?.acknowledge(evidence)
          params.acknowledgeStops?.(evidence)
        },
        ...(initialUnlisted && params.unlisted ? { unlisted: { stop: params.unlisted.stop } } : {})
      },
      backgroundStop: params.taskId ? 'task' : 'all'
    })
    return { ok: true, value: { ...named, cancelled } }
  }
  return cancelPendingPrompt(ctx, params)
}

async function cancelPendingPrompt(
  ctx: AgentSessionTurnContext,
  { clientOperationId, prompt, turnId }: CancelRequest & { clientOperationId: string }
): Promise<TurnOutcome<AgentSessionCancelResult>> {
  const named = turnId !== undefined ? { turnId } : {}
  const pending = prompt ? await validatePendingPrompt(ctx, prompt) : undefined
  if (!pending || pending.ok) {
    const accepted = await acceptStopTarget(ctx)
    if (!accepted.ok) {
      return accepted
    }
  }
  try {
    return await performCancel(ctx, { clientOperationId, ...named, ...(prompt ? { prompt } : {}) })
  } catch (error) {
    if (ctx.operationReceipt?.isCommitted()) {
      // Acceptance is durable; report uncertainty on the captured prompt’s turn.
      const raised = pending?.ok ? pending.item.turnScope : undefined
      const raisedTurnId =
        raised?.kind === 'turn'
          ? (readAgentJournalTurn(
              (await ctx.journal.reads.itemBody(raised.turnItemId)) ?? undefined
            )?.turnId ?? null)
          : null
      await noteStructuredAgentSessionStopUnconfirmed(
        ctx,
        { turnId: turnId ?? raisedTurnId, operationId: clientOperationId },
        error
      )
    }
    throw error
  }
}

async function atRest(ctx: AgentSessionTurnContext): Promise<boolean> {
  return !(await isMainAgentWorking(ctx))
}

/** Tasks outlive their opening turn, so feedback is thread-scoped and keyed by Stop operation. */
async function stopCapturedBackgroundTasks(
  ctx: AgentSessionTurnContext,
  stop: {
    operationId: string
    commandsOnly?: true
    work: Parameters<typeof stopStructuredAgentSessionBackgroundWork>[1]
    backgroundStop: 'task' | 'all'
  }
): Promise<boolean> {
  let result: { cancelled: boolean; stillRunning?: true }
  try {
    result = await stopStructuredAgentSessionBackgroundWork(ctx, stop.work, () => atRest(ctx))
  } catch (error) {
    // Lost contact proves nothing; report unconfirmed, never “not stopped”.
    await noteStructuredAgentSessionStopUnconfirmed(
      ctx,
      { turnId: null, operationId: stop.operationId },
      error,
      AGENT_JOURNAL_THREAD_SCOPE
    )
    return false
  }
  if (result.stillRunning || (stop.commandsOnly && !result.cancelled)) {
    await noteBackgroundStopFailed(ctx, stop.operationId, stop.backgroundStop)
    return false
  }
  return result.cancelled
}

async function noteBackgroundStopFailed(
  ctx: AgentSessionTurnContext,
  operationId: string,
  backgroundStop: 'task' | 'all'
): Promise<void> {
  const words = agentSessionFailureWords(
    agentSessionFailureFact('backgroundTaskNotStopped', { backgroundStop }),
    { surface: 'row' }
  )
  await writeStructuredAgentSessionStopNote(
    ctx,
    operationId,
    { kind: 'status', ...words },
    AGENT_JOURNAL_THREAD_SCOPE
  )
}
