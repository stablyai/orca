import type { AgentSessionCancelResult } from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import type { ChatStopTarget } from './structured-agent-session-chat-stop-target'
import { structuredAgentSessionFailureWordsContext } from './structured-agent-session-send-preparation'
import { structuredAgentSessionStopNoteIdentity } from './structured-agent-session-command-turn'
import type { StructuredAgentSessionStopWindDown } from '../termination/structured-agent-session-stop-wind-down'
import {
  finishStructuredWorkerInterrupt,
  refuseWorkerChatInterrupt,
  type StructuredWorkerInterrupt,
  type StructuredWorkerInterruptResult
} from '../termination/structured-worker-turn-interrupt'
import type { AgentSessionCloseObserver } from '../providers/structured-agent-session-adapter-stop'
import { performCancel } from './structured-agent-session-turns-cancel'
import type { AcceptedChatStop } from './structured-agent-session-cancel-target'
import type { AgentSessionTurnContext, TurnOutcome } from './structured-agent-session-turns'

export type CapturedChatStopWindDown = {
  owed: StructuredAgentSessionStopWindDown
  ctx: AgentSessionTurnContext
  stopChild: () => Promise<void>
}

export async function stopCapturedChatChild(
  context: StructuredAgentSessionMutationContext,
  ctx: AgentSessionTurnContext,
  target: ChatStopTarget,
  input: {
    settled: boolean
    acceptedStop: AcceptedChatStop
    operationId: string
    named: { turnId?: string }
    workerInterrupt?: StructuredWorkerInterrupt
    logChildEnd: (error: unknown) => void
    setWindDown: (windDown: CapturedChatStopWindDown) => void
  }
): Promise<TurnOutcome<AgentSessionCancelResult>> {
  const { sessionId } = ctx
  const { settled, acceptedStop, operationId, named, workerInterrupt, logChildEnd, setWindDown } =
    input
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
      setWindDown({
        ctx,
        stopChild,
        owed: {
          outcome: stopOutcome,
          feedbackId,
          operationId,
          noteFence: () =>
            context.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? ctx.fence,
          waitsForProvider: false,
          stoppedAt: Date.now(),
          stopNote: structuredAgentSessionStopNoteIdentity(operationId)
        }
      })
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
      clientOperationId: operationId,
      ...named,
      acceptedStop,
      workerInterrupt,
      stopChild,
      onStopChildError: logChildEnd,
      // Host drops the child only after proven exit; no other work runs meanwhile.
      childReleased: () => context.sessions.get(sessionId)?.child !== child,
      endSession: (owed) => {
        stopOutcome = owed.outcome
        owed.feedbackId = feedbackId
        const capturedTurn = target.turnId
        setWindDown({
          owed,
          ctx,
          stopChild:
            workerInterrupt && capturedTurn !== null
              ? async () => {
                  let result: StructuredWorkerInterruptResult
                  try {
                    result = await finishStructuredWorkerInterrupt(
                      ctx,
                      { turnId: capturedTurn, stoppedAt: owed.stoppedAt },
                      stopChild,
                      workerInterrupt
                    )
                  } catch (error) {
                    logChildEnd(error)
                    result = {
                      state: 'refused',
                      message: 'Orca could not confirm the turn ended.'
                    }
                  }
                  if (result.state === 'refused') {
                    await refuseWorkerChatInterrupt(
                      ctx,
                      workerInterrupt,
                      capturedTurn,
                      result.message
                    )
                  } else {
                    workerInterrupt.onResult(result)
                  }
                }
              : stopChild
        })
      },
      withdrewQueued: Promise.resolve(settled),
      noteFence: () => context.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? ctx.fence,
      // Bind settlement to this event or the existing Stop it repeats.
      opensSettle: true
    }
  )
}
