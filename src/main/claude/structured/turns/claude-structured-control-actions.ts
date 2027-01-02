import { claudeRelayOpenWork } from '../../relay/claude-relay-markers'
import { keptClaudeAgentRelay } from '../../relay/claude-kept-agent-connection'
import type { AgentChildWorkStopAcknowledgement } from '#shared/agent-status/child-work/agent-child-work-stop-targets'
import {
  isClaudeElicitationReply,
  type ClaudePromptClaim,
  type ClaudePromptReply
} from '../permissions/claude-prompt-registry'
import {
  claudeLeftUnanswered,
  ClaudeControlRequestError,
  ClaudeControlRequestTimeoutError
} from '../../sdk-transport/claude-agent-sdk-control-requests'
import { providerDiagnosticOf } from '#shared/agent-session/failures/agent-session-failure'
import type { AgentSessionCancelOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-stop'
import { settleCancelledClaudeDispatchWaiters } from '../dispatch/claude-structured-dispatch'
import type { ClaudeLateDispatchSettlement } from './claude-replay-turn-resolution'
import type { ClaudeSession } from '../claude-structured-session-state'
import { CLAUDE_STOP_GRACE_MS } from './claude-request-end-wait'

const INTERRUPT_CANCEL_QUEUED_CAPABILITY = 'interrupt_cancel_queued_v1'
/** Claude names the turns a schedule starts. */
const WAKEUP_SOURCE_CAPABILITY = 'lifecycle_wakeup_source_v1'

export function supportsClaudeQueuedInterruptCancellation(session: ClaudeSession): boolean {
  return session.capabilities.includes(INTERRUPT_CANCEL_QUEUED_CAPABILITY)
}

export type ClaudeTurnCancellationGuard = () => boolean | Promise<boolean>

/** A card Claude drops after Orca's interrupt records that its turn ended, unless Claude refused. */
async function interruptMarkingOpenCards<T>(
  session: ClaudeSession,
  interrupt: () => Promise<T>
): Promise<T> {
  const unmark = session.translator?.journalPrompts.markTurnStopped()
  const resumeMoves = session.childWork.step.stop()
  try {
    return await interrupt()
  } catch (error) {
    if (error instanceof ClaudeControlRequestError) {
      unmark?.()
      resumeMoves()
    }
    throw error
  }
}

/** Turn-only interrupt via the Agent SDK query's own interrupt(), keeping queued sends and the process. */
export async function interruptClaudeTurnOnly(
  request: { sessionId: string; turnId: string; fence: number },
  sessions: Map<string, ClaudeSession>,
  timeoutMs?: number
): Promise<AgentSessionCancelOutcome> {
  const session = sessions.get(request.sessionId)
  if (!session || session.fence !== request.fence) {
    return { cancelled: false, refusal: { turnNotRunning: true } }
  }
  const liveTurnId = session.translator?.currentTurnId ?? null
  if (liveTurnId !== request.turnId && session.translator?.commandTurnId !== request.turnId) {
    return { cancelled: false, refusal: { turnNotRunning: true } }
  }
  const boundedTimeoutMs = Math.min(timeoutMs ?? CLAUDE_STOP_GRACE_MS, CLAUDE_STOP_GRACE_MS)
  try {
    await interruptMarkingOpenCards(session, () =>
      session.connection.interrupt({ timeoutMs: boundedTimeoutMs })
    )
    return { cancelled: true, turnId: request.turnId }
  } catch (error) {
    if (error instanceof ClaudeControlRequestError) {
      const detail = providerDiagnosticOf(error)
      return { cancelled: false, refusal: detail ? { detail } : {} }
    }
    throw error
  }
}

/** Cancel queued sends atomically when supported; otherwise withdraw UUIDs from the interrupt receipt. */
export async function cancelClaudeTurn(
  session: ClaudeSession,
  timeoutMs: number | undefined,
  isCurrent: ClaudeTurnCancellationGuard = () => true,
  onDispatchSettledLate?: ClaudeLateDispatchSettlement,
  stoppedAt?: number
): Promise<AgentSessionCancelOutcome> {
  // Interrupt is session-scoped; recheck ownership immediately before sending.
  const remaining = () =>
    stoppedAt === undefined
      ? timeoutMs
      : Math.min(timeoutMs ?? CLAUDE_STOP_GRACE_MS, stoppedAt + CLAUDE_STOP_GRACE_MS - Date.now())
  const interruptTimeout = remaining()
  if (!(await isCurrent()) || (interruptTimeout !== undefined && interruptTimeout <= 0)) {
    return { cancelled: false }
  }
  const cancelQueued = supportsClaudeQueuedInterruptCancellation(session)
  try {
    const receipt = await interruptMarkingOpenCards(session, () =>
      session.connection.interrupt({
        ...(cancelQueued ? { cancelQueued: true } : {}),
        timeoutMs: interruptTimeout
      })
    )
    if (cancelQueued) {
      settleCancelledClaudeDispatchWaiters(session, receipt?.cancelled ?? [], onDispatchSettledLate)
    } else {
      const withdrawn: string[] = []
      for (const uuid of receipt?.still_queued ?? []) {
        const withdrawalTimeout = remaining()
        if (!(await isCurrent()) || (withdrawalTimeout !== undefined && withdrawalTimeout <= 0)) {
          break
        }
        if (
          await session.connection
            .cancelAsyncMessage(uuid, { timeoutMs: withdrawalTimeout })
            .catch(() => false)
        ) {
          withdrawn.push(uuid)
        }
      }
      settleCancelledClaudeDispatchWaiters(session, withdrawn, onDispatchSettledLate)
    }
    return { cancelled: true }
  } catch (error) {
    // Only an explicit refusal proves the interrupt had no effect; it lets Stop end the process.
    if (error instanceof ClaudeControlRequestError) {
      const detail = providerDiagnosticOf(error)
      return { cancelled: false, refusal: detail ? { detail } : {} }
    }
    throw error
  }
}

/** Acknowledgements are provisional: the CLI also reports success for unknown tasks. */
export async function stopClaudeBackgroundTasks(
  session: ClaudeSession,
  timeoutMs: number | undefined,
  isCurrent: ClaudeTurnCancellationGuard,
  taskIds: readonly string[],
  acknowledge: (acknowledgement: AgentChildWorkStopAcknowledgement) => void = () => {}
): Promise<{ cancelled: boolean }> {
  let cancelled = false
  // Continue after individual failures; a timeout aborts to avoid one deadline per task.
  let failure: { error: unknown } | undefined
  for (const taskId of taskIds) {
    if (!(await isCurrent())) {
      break
    }
    const task = session.childWork.taskInvocations.get(taskId)
    const requested = task?.stopRequested
    if (task) {
      task.stopRequested = true
    }
    try {
      await session.connection.stopTask(taskId, { timeoutMs })
      cancelled = true
      acknowledge({ taskId })
    } catch (error) {
      if (
        task &&
        !requested &&
        error instanceof ClaudeControlRequestError &&
        !claudeLeftUnanswered(error)
      ) {
        delete task.stopRequested
      }
      if (error instanceof ClaudeControlRequestTimeoutError) {
        throw error
      }
      if (!(error instanceof ClaudeControlRequestError)) {
        failure ??= { error }
      }
    }
  }
  if (failure) {
    throw failure.error
  }
  return { cancelled }
}

export async function stopCurrentClaudeBackgroundTasks(input: {
  sessions: ReadonlyMap<string, ClaudeSession>
  session: ClaudeSession
  sessionId: string
  fence: number
  taskIds: readonly string[]
  timeoutMs: number | undefined
  acknowledge?: (acknowledgement: AgentChildWorkStopAcknowledgement) => void
}): Promise<{ cancelled: boolean }> {
  const { sessions, session, sessionId, fence } = input
  const acquisitionGeneration = session.acquisitionGeneration
  const isCurrent = () =>
    sessions.get(sessionId) === session &&
    session.fence === fence &&
    session.acquisitionGeneration === acquisitionGeneration
  return stopClaudeBackgroundTasks(
    session,
    input.timeoutMs,
    isCurrent,
    input.taskIds,
    input.acknowledge
  )
}

export async function answerClaudePrompt(
  session: ClaudeSession,
  claim: ClaudePromptClaim,
  reply: ClaudePromptReply
): Promise<void> {
  if (!session.prompts.ownsClaim(claim)) {
    throw new Error(`claude is no longer waiting on ${claim.itemId}`)
  }
  session.prompts.forget(claim.found.prompt)
  claim.found.prompt.settle(reply)
  session.translator?.journalPrompts.resolve(
    claim.found.prompt.promptKey,
    !isClaudeElicitationReply(reply) || reply.action === 'accept'
  )
}

/** The adapter's `stopCommand`: Claude ends the process and answers its call, and the turn goes on. */
export function stopClaudeCommand(
  sessions: ReadonlyMap<string, ClaudeSession>,
  { sessionId, fence, callId }: { sessionId: string; fence: number; callId: string },
  timeoutMs: number | undefined
): Promise<{ cancelled: boolean }> {
  const session = sessions.get(sessionId)
  const taskIds = [...(session?.childWork.live ?? [])].flatMap(([id, task]) =>
    task.kind === 'command' && task.toolUseId === callId ? [id] : []
  )
  return session && taskIds.length > 0
    ? stopCurrentClaudeBackgroundTasks({ sessions, session, sessionId, fence, taskIds, timeoutMs })
    : Promise.resolve({ cancelled: false })
}

/** Which background-task stops a live chat supports. */
export function claudeBackgroundTaskStops(sessions: ReadonlyMap<string, ClaudeSession>) {
  return (sessionId: string) => {
    const session = sessions.get(sessionId)
    return session
      ? {
          supportsTaskStop: true,
          supportsStopAll: true,
          // Why: without atomic queued cancellation a failed withdrawal could still run after Stop,
          // and a kept agent launched without per-task stops ends its tasks on interrupt anyway.
          // A live schedule has no Stop of its own, so only ending the agent stops it.
          turnStopSparesTasks:
            supportsClaudeQueuedInterruptCancellation(session) &&
            session.capabilities.includes(WAKEUP_SOURCE_CAPABILITY) &&
            !session.schedules.any &&
            keptClaudeAgentRelay(session.connection)?.sparesTasks !== false
        }
      : undefined
  }
}

/** The adapter's `awaitsSchedule`: a prompt due soon, or at any time, that only this process can start. */
export function claudeAwaitsScheduleOf(sessions: ReadonlyMap<string, ClaudeSession>) {
  return (sessionId: string, now: number, anyTime = false): boolean => {
    const schedules = sessions.get(sessionId)?.schedules
    return !!(anyTime ? schedules?.mayStillFire(now) : schedules?.dueSoon(now))
  }
}

/** The adapter's `relayOpenWork`: a chat's open work for the daemon's detached idle stop. */
export function claudeRelayOpenWorkOf(sessions: ReadonlyMap<string, ClaudeSession>) {
  return (sessionId: string, rootTurnRunning: boolean): Record<string, string[][]> | null => {
    const session = sessions.get(sessionId)
    return session
      ? claudeRelayOpenWork(
          session,
          rootTurnRunning ||
            session.dispatchWaiters.some((waiter) => waiter.commandLifecycle === 'started')
        )
      : null
  }
}
