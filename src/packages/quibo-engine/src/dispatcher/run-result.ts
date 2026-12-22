import type { Actor, EngineContext, RunOutcome, RunSession } from '../contracts'
import { stripControls } from '../tickets/access'
import { outputOf, stopReport } from './stop-report'
import { usageLimitPause } from './usage-limit'

export type RunResult = {
  /** Null when the agent finished. */
  failed: { status: 'needs-owner' | 'waiting'; reason: string } | null
  /** What the run leaves as a comment on the ticket; may be empty. */
  notes: string
}

/** Reads what an agent's end means for its ticket, and settles a usage limit on this machine. */
export async function resultOf(
  context: EngineContext,
  actor: Actor,
  session: RunSession,
  outcome: RunOutcome,
  /** An agent this engine stopped itself has nothing to tell the owner. */
  stoppedByUs: boolean,
  budgetStop: string | null
): Promise<RunResult> {
  if (outcome.kind === 'done') {
    return { failed: null, notes: stripControls(outcome.summary) }
  }
  const readable = !stoppedByUs && outcome.kind !== 'usage-limit'
  const report = stopReport(outcome, readable ? await outputOf(context.runner, session) : null)
  if (outcome.kind === 'usage-limit' && actor.machineId) {
    const pause = usageLimitPause(outcome.resetsAt, context.clock.now(), outcome.resetZone)
    await context.machines.seen(actor, actor.machineId, { blockedReason: pause })
    // The ticket runs again after the reset, so the stalled agent must not stay around.
    await context.runner.stop(session)
    if (!budgetStop) {
      return { failed: { status: 'waiting', reason: pause }, notes: '' }
    }
  }
  return {
    failed: { status: 'needs-owner', reason: budgetStop ?? report.reason },
    notes: stoppedByUs ? '' : report.comment
  }
}
