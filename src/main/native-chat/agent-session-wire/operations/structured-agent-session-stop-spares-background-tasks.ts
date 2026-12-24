import { agentChildWorkStopTargets } from '../../../../shared/agent-status/child-work/agent-child-work-stop-targets'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { stopReachesUnrecordedWork } from '../delivery/structured-agent-session-queued-stop'
import { readContextStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import {
  stopIsAPersons,
  type JournalLatestStop
} from '../../agent-session-journal/context-epochs/journal-stop-turn-end'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import type { AgentSessionTurnContext } from './structured-agent-session-turns'

/** Ending the agent would kill background tasks its turn interrupt spares and a person can stop one by one. */
export async function stopSparesBackgroundTasks(
  context: StructuredAgentSessionMutationContext,
  ctx: AgentSessionTurnContext
): Promise<boolean> {
  return (
    ctx.adapter.backgroundTaskStops?.(ctx.sessionId)?.turnStopSparesTasks === true &&
    agentChildWorkStopTargets(context.readChildWork(ctx.sessionId)).length > 0 &&
    // Why: work missing from the task strip has no Stop of its own, so only ending the agent stops it.
    !context.childWorkIncomplete(ctx.sessionId) &&
    // Why: an active goal restarts the stopped work when a spared task wakes the agent.
    (await ctx.journal.reads.threadGoalSource()).goal?.status !== 'active' &&
    !(await repeatsUnendedStop(ctx))
  )
}

/** An acknowledged interrupt may never end its reply; a repeated Stop then has to end the agent. */
async function repeatsUnendedStop(ctx: AgentSessionTurnContext): Promise<boolean> {
  const earlier = await ctx.journal.stopMarks.latest()
  if (!earlier || !stopIsAPersons(earlier.event.reason)) {
    return false
  }
  const stoppedWorkRuns = async (): Promise<boolean> => {
    const { activeTurn, working } = await readContextStructuredAgentSessionWork(ctx, {
      kind: 'turn'
    })
    if (!activeTurn) {
      return working && (await stopReachesUnrecordedWork(ctx, undefined)) === 'repeat'
    }
    return (
      (await ctx.journal.stopMarks.personStopDecides(activeTurn.turnId)) ||
      sentBeforeStop(ctx, readAgentJournalTurn(activeTurn.item.body)?.userItemId, earlier)
    )
  }
  if (!(await stoppedWorkRuns())) {
    return false
  }
  // A hurried second press must not kill tasks while the first Stop is still within its grace.
  await ctx.adapter.awaitStoppedRequestEnd?.(ctx.sessionId, Math.min(earlier.event.at, Date.now()))
  return stoppedWorkRuns()
}

/** A Stop pressed before the send's turn opened names no turn, yet asked for that turn to end. */
async function sentBeforeStop(
  ctx: AgentSessionTurnContext,
  userItemId: string | undefined,
  stop: JournalLatestStop
): Promise<boolean> {
  // A turn a finished background task opened has no send, so its first Stop repeats nothing.
  if (userItemId === undefined) {
    return false
  }
  const { submission } = await ctx.journal.reads.input({
    kind: 'input-for-item',
    itemId: userItemId
  })
  return submission?.submittedSequence !== undefined && submission.submittedSequence < stop.sequence
}
