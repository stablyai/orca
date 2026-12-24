import { agentChildWorkStopTargets } from '../../../../shared/agent-status/child-work/agent-child-work-stop-targets'
import { stopReachesUnrecordedWork } from '../delivery/structured-agent-session-queued-stop'
import { readContextStructuredAgentSessionTurn } from '../observations/structured-agent-session-read-work'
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
    !(await repeatsUnendedStop(ctx))
  )
}

/** An acknowledged interrupt may never end its reply; a repeated Stop then has to end the agent. */
async function repeatsUnendedStop(ctx: AgentSessionTurnContext): Promise<boolean> {
  const stoppedWorkRuns = async (): Promise<boolean> => {
    const { activeTurnId, working } = await readContextStructuredAgentSessionTurn(ctx)
    return activeTurnId === null
      ? working && (await stopReachesUnrecordedWork(ctx, undefined)) === 'repeat'
      : ctx.journal.stopMarks.personStopDecides(activeTurnId)
  }
  const earlier = await ctx.journal.stopMarks.latest()
  if (!earlier || !(await stoppedWorkRuns())) {
    return false
  }
  // A hurried second press must not kill tasks while the first Stop is still within its grace.
  await ctx.adapter.awaitStoppedRequestEnd?.(ctx.sessionId, Math.min(earlier.event.at, Date.now()))
  return stoppedWorkRuns()
}
