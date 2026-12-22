import type { Actor, EngineContext, RunSession, Ticket } from '../contracts'
import { SINGLE_STEP } from '../dispatcher/resume-point'
import { stepRecordId } from '../dispatcher/step-records'
import { knownCost } from '../runner/session-usage'

/** Counts agents that died while no engine was there to see it. Never throws. */
export async function recordLeftUsage(
  context: EngineContext,
  actor: Actor,
  ticket: Ticket,
  sessions: RunSession[]
): Promise<void> {
  const { machineId } = actor
  if (!machineId || !context.runner.usage) {
    return
  }
  try {
    for (const session of sessions) {
      const usage = await context.runner.usage(session)
      if (!usage) {
        continue
      }
      const { claimNumber, step, round = 1 } = usage
      const steps = ticket.workflowName
        ? (await context.workflows.get(actor, ticket.workflowName)).steps
        : SINGLE_STEP
      const index = steps.findIndex(({ name }) => name === step)
      const uids = steps.map((_, at) => stepRecordId(ticket.id, claimNumber, at, 'spend', round))
      // Asked by name too: an edited workflow may have moved the step since it was recorded.
      const known = await context.db.query(
        `SELECT 1 FROM session_usage WHERE ticket_id = $1 AND claim_number = $2 AND step = $3
           AND ($4 = 1 OR session_uid = ANY($5))`,
        [ticket.id, claimNumber, step, round, uids]
      )
      if (known.length > 0 || index === -1) {
        continue
      }
      await context.budget.record(actor, {
        ticketId: ticket.id,
        machineId,
        amount: knownCost(usage.models),
        uid: uids[index],
        usage
      })
    }
  } catch (error) {
    console.error(`[recovery] could not record usage of ticket ${ticket.number}`, error)
  }
}
