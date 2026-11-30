// Atomically accept Stop/withdrawals/receipt before acting on the captured target.
// Queue session-ending wind-down in the mutation’s tick; saved failures answer from the receipt.

import type { UsageLimitContinueIdentity } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import { usageLimitStopWithdrawal } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type {
  AgentSessionCancelResult,
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import type { MutationPlan } from './structured-agent-session-mutation-plans'
import { captureChatStopTarget } from './structured-agent-session-chat-stop-target'
import {
  stopCapturedChatChild,
  type CapturedChatStopWindDown
} from './structured-agent-session-chat-stop-child'
import { openForWrite } from './structured-agent-session-send-preparation'
import { acceptCapturedChatStop } from './structured-agent-session-stop-acceptance'
import {
  noteStructuredAgentSessionStopUnconfirmed,
  writeStructuredAgentSessionStopNote
} from '../termination/structured-agent-session-stop-unconfirmed-note'
import { STOP_NOTE_CANCELLATION_REQUESTED } from '../termination/structured-agent-session-turn-stop-notes'
import { endStoppedStructuredAgentSession } from '../termination/structured-agent-session-stop-wind-down'
import type { AcceptedChatStop } from './structured-agent-session-cancel-target'
import { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import { readOrderedHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import type { AgentSessionTurnContext, TurnOutcome } from './structured-agent-session-turns'
import {
  refuseWorkerChatInterrupt,
  type StructuredWorkerInterrupt
} from '../termination/structured-worker-turn-interrupt'
import {
  isStructuredAgentSessionCommandTurnId,
  structuredAgentSessionCommandWasStopped
} from './structured-agent-session-command-turn'

type ChatStopOutcome = TurnOutcome<AgentSessionCancelResult>

export type StructuredAgentSessionChatStopRun = { outcome: ChatStopOutcome; endsSession: boolean }

export function mutateWithChatStop<TValue>(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: {
    envelope: AgentSessionMutationEnvelope
    turnId?: string
    workerInterrupt?: StructuredWorkerInterrupt
    stoppedPrePrompt?: boolean
    stoppedSend?: boolean
  },
  plan: MutationPlan<TValue>,
  run: (
    ctx: AgentSessionTurnContext,
    stop: () => Promise<StructuredAgentSessionChatStopRun>
  ) => Promise<TurnOutcome<TValue>>
): Promise<AgentSessionMutationResult<TValue>> {
  const { envelope, turnId, workerInterrupt } = params
  const { sessionId } = envelope
  // Replayed Stops owe no second wind-down.
  let windDown: CapturedChatStopWindDown | undefined
  let withdrawnCut: UsageLimitContinueIdentity | undefined
  let reached = params.stoppedPrePrompt === true
  const named = turnId !== undefined ? { turnId } : {}
  const logChildEnd = (error: unknown) =>
    context.deps.logger.warn('ending the agent process on Stop failed', {
      scope: 'stop-child',
      sessionId,
      operationId: envelope.clientOperationId,
      error
    })
  const stop = async (contextForTurn: AgentSessionTurnContext): Promise<ChatStopOutcome> => {
    const ctx: AgentSessionTurnContext = workerInterrupt
      ? {
          ...contextForTurn,
          readWork: (operation) =>
            readOrderedHostStructuredAgentSessionWork(
              { store: context.deps.store, sessions: context.sessions },
              sessionId,
              operation,
              workerInterrupt.signal
            )
        }
      : contextForTurn
    // Capture once on the lane; the acceptance receipt owns the exact-cut withdrawal.
    if (turnId === undefined && !params.workerInterrupt) {
      withdrawnCut = usageLimitStopWithdrawal(await ctx.journal.reads.usageLimitCut())
    }
    const operations = params.workerInterrupt
      ? []
      : context.acquireAborts.captureOperations(sessionId)
    const flight = context.startFlights.get(sessionId)
    const target = await captureChatStopTarget(ctx, {
      child: context.sessions.get(ctx.sessionId)?.child ?? null,
      ...named,
      endsSession: true,
      ...(workerInterrupt ? { workerInterrupt: true } : {}),
      stoppedPrePrompt: reached || operations.length > 0 || flight !== undefined,
      stoppedSend: params.stoppedSend,
      withdrawsContinue: withdrawnCut !== undefined
    })
    if (!target) {
      return { ok: true, value: { ...named, cancelled: false } }
    }
    workerInterrupt?.beforeInterrupt()
    const previouslyStopped =
      target.turnId !== null &&
      isStructuredAgentSessionCommandTurnId(target.turnId) &&
      (await structuredAgentSessionCommandWasStopped(ctx.journal, target.turnId))
    const accepted = await acceptCapturedChatStop(
      ctx,
      target,
      caller.callerKey,
      params.stoppedSend === true || withdrawnCut !== undefined,
      workerInterrupt ? true : undefined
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
    const noteRequested =
      !workerInterrupt &&
      ((target.reach === 'interrupt' && (target.marks || target.turnId !== null)) ||
        accepted.value.settled)
    const acceptedStop: AcceptedChatStop = {
      turnId: noteTurnId,
      turnScope: target.turnScope,
      previouslyStopped,
      ...(noteRequested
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
      return await stopCapturedChatChild(context, ctx, target, {
        settled: accepted.value.settled || reached || flight !== undefined,
        acceptedStop,
        operationId: envelope.clientOperationId,
        named,
        workerInterrupt,
        logChildEnd,
        setWindDown: (owed) => {
          windDown = owed
        }
      })
    } catch (error) {
      if (workerInterrupt) {
        await refuseWorkerChatInterrupt(
          ctx,
          workerInterrupt,
          turnId,
          'Orca could not reach the current turn.'
        )
        throw error
      }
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
      acceptanceRecord: {
        kind: 'stop-continue',
        enabled: turnId === undefined && !params.workerInterrupt
      },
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
  return workerInterrupt
    ? result.then(async (value) => {
        await shutdown
        return value
      })
    : result
}
