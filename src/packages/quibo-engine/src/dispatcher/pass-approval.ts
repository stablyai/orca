import type { EngineContext, TicketStatus } from '../contracts'
import { rejectedReason } from '../approvals'
import { awaitApproval } from './await-approval'
import { githubTakesOver } from './await-github'
import type { ClaimedRun } from './claimed-run'
import { noReturnsLeft } from './finished-step'
import type { Move, Position } from './position'
import { moveBack } from './position-moves'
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

/**
 * Waits for the step's approval. A move says where a rejection sent the ticket, already stored;
 * 'superseded' that GitHub decides about the step now.
 */
export async function passApproval(
  context: EngineContext,
  run: ClaimedRun,
  { index, resuming, position, reopensAtStart, claimLost, online, held, finish }: Gate
): Promise<'passed' | 'stopped' | 'parked' | 'superseded' | Move> {
  const { actor, ticket, steps } = run
  const step = steps[index]
  const round = position?.round ?? null
  const wasReopened = async () =>
    (await countPersonReopens(context, actor, ticket.id)) > reopensAtStart
  const approval = await awaitApproval(
    context,
    run,
    step,
    resuming,
    claimLost,
    online,
    held,
    round,
    wasReopened,
    async () => position !== null && githubTakesOver(context, run, position, index),
    step.passesOn
      ? `There is no pull request to merge: waiting for the owner to approve the result at ${step.name}`
      : undefined
  )
  if (approval === 'abandoned') {
    return 'stopped'
  }
  if (approval === 'parked') {
    return 'parked'
  }
  if (approval === 'superseded') {
    return 'superseded'
  }
  if (approval.decision === 'rejected') {
    const { note } = approval
    const returns = position && step.kind === 'person' && step.returnsTo
    if (returns) {
      const why = { from: 'person' as const, step: step.name, text: note }
      const back = moveBack(position, steps, index, why, context.clock.now())
      if (back) {
        return (await finish(null, '', back)) ? back : 'stopped'
      }
    }
    const why = note ? rejectedReason(step.name, note) : `The "${step.name}" step was rejected`
    await finish('needs-owner', returns ? noReturnsLeft(step.name, 'was rejected') : why)
    return 'stopped'
  }
  if (await online(wasReopened)) {
    await finish('open', '')
    return 'stopped'
  }
  return 'passed'
}
