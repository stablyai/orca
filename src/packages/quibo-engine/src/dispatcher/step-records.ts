import { createHash } from 'node:crypto'
import type { EngineContext, Id, RunOutcome } from '../contracts'
import type { ClaimedRun } from './claimed-run'
import { throughOutage } from './through-outage'
import { keepUnsent } from './unsent'

/** The same for a step adopted after a restart, so the database drops its second record. */
export function stepRecordId(
  ticketId: Id,
  claimNumber: number,
  index: number,
  kind: 'comment' | 'spend' | `question ${number | 'closed'}`,
  round = 1
): string {
  const again = round > 1 ? [round] : []
  const key = JSON.stringify([ticketId, claimNumber, index, kind, ...again])
  const hex = createHash('sha256').update(key).digest('hex')
  // UUIDv8: the version and variant digits are fixed, the rest is the hash.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export async function recordCost(
  context: EngineContext,
  run: ClaimedRun,
  index: number,
  { cost, usage }: RunOutcome,
  round?: number
): Promise<void> {
  // Outlasts a lost claim: the money is already spent.
  const online = throughOutage(run.pollMs, run.isStopping)
  const { claimNumber } = run.claim
  const spend = {
    ticketId: run.ticket.id,
    machineId: run.claim.machineId,
    amount: cost,
    uid: stepRecordId(run.ticket.id, claimNumber, index, 'spend', round),
    ...(usage ? { usage: { ...usage, claimNumber, step: run.steps[index].name } } : {})
  }
  const sent = keepUnsent(context, { kind: 'spend', actor: run.actor, spend })
  try {
    await online(() => context.budget.record(run.actor, spend))
    sent()
  } catch (error) {
    // The ticket's result matters more than its bookkeeping.
    console.error(`[dispatcher] could not record spend for ticket ${run.ticket.number}`, error)
  }
}
