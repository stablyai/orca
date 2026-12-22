import type { EngineContext, TicketStatus } from '../contracts'
import { rejectedReason } from '../approvals'
import { awaitApproval } from './await-approval'
import type { ClaimedRun } from './claimed-run'
import { noReturnsLeft } from './finished-step'
import { moveBack, type Move, type Position } from './position'
import type { Outage } from './through-outage'
import { countPersonReopens } from './ticket-status'

type Gate = {
  index: number
  resuming: boolean
  /** Null where the workflow keeps none. */
  position: Position | null
  reopensAtStart: number
  claimLost: () => boolean
  online: Outage
  held: <T>(write: () => Promise<T>) => Promise<T | false>
  finish: (status: TicketStatus | null, reason: string, move?: Move) => Promise<boolean>
}

/** Waits for the step's approval. A move says where a rejection sent the ticket, already stored. */
export async function passApproval(
  context: EngineContext,
  run: ClaimedRun,
  { index, resuming, position, reopensAtStart, claimLost, online, held, finish }: Gate
): Promise<'passed' | 'stopped' | Move> {
  const { actor, ticket, steps } = run
  const step = steps[index]
  const round = position?.round ?? null
  const approval = await awaitApproval(context, run, step, resuming, claimLost, online, held, round)
  if (approval === 'abandoned') {
    return 'stopped'
  }
  if (approval.decision === 'rejected') {
    const { note } = approval
    const returns = position && step.kind === 'person' && step.returnsTo
    if (returns) {
      const back = moveBack(position, steps, index, { from: 'person', step: step.name, text: note })
      if (back) {
        return (await finish(null, '', back)) ? back : 'stopped'
      }
    }
    const why = note ? rejectedReason(step.name, note) : `The "${step.name}" step was rejected`
    await finish('needs-owner', returns ? noReturnsLeft(step.name, 'was rejected') : why)
    return 'stopped'
  }
  if ((await online(() => countPersonReopens(context, actor, ticket.id))) > reopensAtStart) {
    await finish('open', '')
    return 'stopped'
  }
  return 'passed'
}
