// Atomically accept Stop/withdrawals/receipt before acting on the captured target.
// Queue session-ending wind-down in the mutation’s tick; saved failures answer from the receipt.

import type { UsageLimitContinueIdentity } from '#shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import { usageLimitStopWithdrawal } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type {
  AgentSessionCancelResult,
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult
} from '#shared/agent-session/agent-session-wire'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import type { MutationPlan } from './structured-agent-session-mutation-plans'
import {
  captureChatStopTarget,
  type ChatStopTarget
} from './structured-agent-session-chat-stop-target'
import {
  openForWrite,
  structuredAgentSessionFailureWordsContext
} from './structured-agent-session-send-preparation'
import { acceptCapturedChatStop } from './structured-agent-session-stop-acceptance'
import {
  noteStructuredAgentSessionStopUnconfirmed,
  writeStructuredAgentSessionStopNote
} from '../termination/structured-agent-session-stop-unconfirmed-note'
import { STOP_NOTE_CANCELLATION_REQUESTED } from '../termination/structured-agent-session-turn-stop-notes'
import {
  endStoppedStructuredAgentSession,
  type StructuredAgentSessionStopWindDown
} from '../termination/structured-agent-session-stop-wind-down'
import {
  keptAgentStillRuns,
  stopKeptAgentTurn
} from '../termination/structured-agent-session-kept-agent-stop'
import { performCancel, type AcceptedChatStop } from './structured-agent-session-turns-cancel'
import { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import type { AgentSessionTurnContext, TurnOutcome } from './structured-agent-session-turns'
import type { AgentSessionCloseObserver } from '../providers/structured-agent-session-adapter-stop'
import { isStructuredAgentSessionCommandTurnId } from '#shared/agent-session/view/structured-agent-session-command-turn-identity'
import {
  structuredAgentSessionStopNoteIdentity,
  structuredAgentSessionCommandWasStopped
} from './structured-agent-session-command-turn'
import { stopSparesBackgroundTasks } from './structured-agent-session-stop-spares-background-tasks'

type ChatStopOutcome = TurnOutcome<AgentSessionCancelResult>

export type StructuredAgentSessionChatStopRun = { outcome: ChatStopOutcome; endsSession: boolean }

/** In-process only: what the place a Stop came from offers the person. */
export type ChatStopSurface = {
  /** Set only where a task strip can stop each background task; otherwise Stop ends them all. */
  sparesListedTasks?: boolean
  /** Ends what runs when the Stop's turn in the chat comes; a chat at rest is left as it is. */
  onlyRunning?: true
}

export function mutateWithChatStop<TValue>(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: {
    envelope: AgentSessionMutationEnvelope
    turnId?: string
    stoppedPrePrompt?: boolean
    stoppedSend?: boolean
    surface: ChatStopSurface
  },
  plan: MutationPlan<TValue>,
  run: (
    ctx: AgentSessionTurnContext,
    stop: () => Promise<StructuredAgentSessionChatStopRun>
  ) => Promise<TurnOutcome<TValue>>
): Promise<AgentSessionMutationResult<TValue>> {
  const { envelope, turnId } = params
  const { sessionId } = envelope
  // Replayed Stops owe no second wind-down.
  let windDown:
    | {
        owed: StructuredAgentSessionStopWindDown
        ctx: AgentSessionTurnContext
        stopChild: () => Promise<void>
      }
    | undefined
  let withdrawnCut: UsageLimitContinueIdentity | undefined
  let reached = params.stoppedPrePrompt === true
  const endsContinue = turnId === undefined && !params.surface.onlyRunning
  const named = turnId !== undefined ? { turnId } : {}
  const logChildEnd = (error: unknown) =>
    context.deps.logger.warn('ending the agent process on Stop failed', {
      scope: 'stop-child',
      sessionId,
      operationId: envelope.clientOperationId,
      error
    })
  const act = async (
    ctx: AgentSessionTurnContext,
    target: ChatStopTarget,
    settled: boolean,
    acceptedStop: AcceptedChatStop,
    endsSession: boolean
  ): Promise<ChatStopOutcome> => {
    if (target.reach === 'kept') {
      await stopKeptAgentTurn(context, sessionId)
      return { ok: true, value: { ...named, cancelled: true } }
    }
    // Turns may advance during acceptance; only a replacement child escapes this Stop.
    const current = context.sessions.get(ctx.sessionId)?.child
    if (target.reach === 'withdraw' || !target.child || current !== target.child) {
      return { ok: true, value: { ...named, cancelled: settled } }
    }
    const { child } = target
    const feedbackId = `child:${child.fence}:${child.generation ?? 'unknown'}`
    let stopOutcome = child.close?.stopOutcome
    const observeClose: AgentSessionCloseObserver = (evidence) => {
      if (stopOutcome && evidence) {
        stopOutcome.root = evidence.root === 'exited' ? 'exited' : stopOutcome.root
        stopOutcome.workload = evidence.workload === 'exited' ? 'exited' : stopOutcome.workload
        if (evidence.deathEvidenceKind) {
          stopOutcome.deathEvidenceKind = evidence.deathEvidenceKind
        }
      }
    }
    const stopChild = async () => {
      try {
        if (context.sessions.get(sessionId)?.child === child) {
          await context.stopAgent(sessionId, {
            recorded: 'user-stop',
            observeClose
          })
        }
      } finally {
        const observed = child.exitObservation?.().close
        observeClose({ ...observed?.processExit, deathEvidenceKind: observed?.deathEvidenceKind })
        if (child.close) {
          child.close.stopOutcome ??= stopOutcome
        }
      }
    }
    if (target.reach === 'close') {
      // Join existing close and retry exit proof; the child already refuses input.
      if (ctx.agent === 'codex') {
        stopOutcome ??= {
          pause: 'unconfirmed',
          interrupt: 'unconfirmed',
          root: 'unproven',
          workload: 'unproven',
          errors: []
        }
        windDown = {
          ctx,
          stopChild,
          owed: {
            outcome: stopOutcome,
            feedbackId,
            operationId: envelope.clientOperationId,
            noteFence: () =>
              context.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? ctx.fence,
            waitsForProvider: false,
            stoppedAt: Date.now(),
            stopNote: structuredAgentSessionStopNoteIdentity(envelope.clientOperationId)
          }
        }
      } else {
        await stopChild().catch(logChildEnd)
      }
      return { ok: true, value: { ...named, cancelled: settled } }
    }
    if (target.reach === 'starting') {
      // Unfinished starts cannot take interrupts; ending them settles handed-over work as unrun.
      await stopChild()
      return { ok: true, value: { ...named, cancelled: true } }
    }
    const record = context.deps.store.getRecord(ctx.sessionId)
    return performCancel(
      { ...ctx, failureTextContext: structuredAgentSessionFailureWordsContext(record) },
      {
        clientOperationId: envelope.clientOperationId,
        ...named,
        acceptedStop,
        stopChild,
        onStopChildError: logChildEnd,
        // Host drops the child only after proven exit; no other work runs meanwhile.
        childReleased: () => context.sessions.get(sessionId)?.child !== child,
        ...(endsSession
          ? {
              endSession: (owed: StructuredAgentSessionStopWindDown) => {
                stopOutcome = owed.outcome
                owed.feedbackId = feedbackId
                windDown = { owed, ctx, stopChild }
              }
            }
          : {}),
        withdrewQueued: Promise.resolve(settled),
        noteFence: () => context.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? ctx.fence,
        // Bind settlement to this event or the existing Stop it repeats.
        opensSettle: true
      }
    )
  }
  const stop = async (ctx: AgentSessionTurnContext): Promise<ChatStopOutcome> => {
    // Capture once on the lane; the acceptance receipt owns the exact-cut withdrawal.
    if (endsContinue) {
      withdrawnCut = usageLimitStopWithdrawal(await ctx.journal.reads.usageLimitSweepCut())
    }
    const operations = context.acquireAborts.captureOperations(sessionId)
    const flight = context.startFlights.get(sessionId)
    if (params.surface.onlyRunning && !reached && operations.length === 0 && !flight) {
      const work = await contextStructuredAgentSessionCurrentWork(ctx)
      if (!work.working() && !work.hasActionablePrompt()) {
        return { ok: true, value: { cancelled: false } }
      }
    }
    const endsSession = !(
      params.surface.sparesListedTasks && (await stopSparesBackgroundTasks(context, ctx))
    )
    const target = await captureChatStopTarget(ctx, {
      child: context.sessions.get(ctx.sessionId)?.child ?? null,
      ...named,
      endsSession,
      stoppedPrePrompt: reached || operations.length > 0 || flight !== undefined,
      stoppedSend: params.stoppedSend,
      keptAgentRuns: keptAgentStillRuns(sessionId),
      withdrawsContinue: withdrawnCut !== undefined
    })
    if (!target) {
      return { ok: true, value: { ...named, cancelled: false } }
    }
    const previouslyStopped =
      target.turnId !== null &&
      isStructuredAgentSessionCommandTurnId(target.turnId) &&
      (await structuredAgentSessionCommandWasStopped(ctx.journal, target.turnId))
    const accepted = await acceptCapturedChatStop(
      ctx,
      target,
      caller.callerKey,
      params.stoppedSend === true || withdrawnCut !== undefined
    )
    if (!accepted.ok) {
      return accepted
    }
    for (const abort of operations) {
      abort()
      reached = true
    }
    // Accepted Stop invalidates claims made even after its early abort.
    if (flight && (target.queued || target.reach === 'withdraw' || target.reach === 'starting')) {
      flight.abort()
    }
    const noteTurnId = accepted.value.turnId ?? target.turnId
    const acceptedStop: AcceptedChatStop = {
      turnId: noteTurnId,
      turnScope: target.turnScope,
      previouslyStopped,
      ...((target.reach === 'interrupt' && (target.marks || target.turnId !== null)) ||
      accepted.value.settled
        ? {
            requestNoteWrite: writeStructuredAgentSessionStopNote(
              ctx,
              noteTurnId ?? envelope.clientOperationId,
              { kind: 'status', text: STOP_NOTE_CANCELLATION_REQUESTED },
              target.turnScope
            )
          }
        : {})
    }
    try {
      return await act(
        ctx,
        target,
        accepted.value.settled || reached || flight !== undefined,
        acceptedStop,
        endsSession
      )
    } catch (error) {
      // Note post-commit failure on the most specific turn, then answer from the durable receipt.
      const stoppedTurnId =
        accepted.value.turnId ??
        (target.named
          ? target.turnId
          : (await contextStructuredAgentSessionCurrentWork(ctx)).activeTurnId())
      await noteStructuredAgentSessionStopUnconfirmed(
        ctx,
        { turnId: stoppedTurnId, operationId: envelope.clientOperationId },
        error
      )
      throw error
    }
  }
  const result = mutateStructuredAgentSession(
    context,
    caller,
    envelope,
    {
      ...plan,
      acceptanceRecord: { kind: 'stop-continue', enabled: endsContinue },
      run: (ctx) =>
        run(ctx, async () => ({ outcome: await stop(ctx), endsSession: windDown !== undefined }))
    },
    openForWrite(context, envelope)
  )
  // Queue in the mutation’s tick so intervening sends wait behind child shutdown.
  const shutdown = context.serialize(sessionId, async () => {
    if (windDown) {
      const { owed, ctx, stopChild } = windDown
      await endStoppedStructuredAgentSession(
        { ...ctx, adapter: context.deps.adapter },
        owed,
        stopChild,
        (error) =>
          context.deps.logger.warn("ending a stopped chat's provider session failed", {
            scope: 'chat-stop',
            sessionId,
            error
          })
      )
    }
  })
  void shutdown.catch(logChildEnd)
  return result
}
