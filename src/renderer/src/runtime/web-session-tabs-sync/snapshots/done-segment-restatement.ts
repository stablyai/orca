import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'

/** A host `done` naming the turn end this renderer already holds as `done` restates it: only
 *  presentation fields (agent, title, updatedAt) moved. Its host turn-end stamp is the turn's
 *  identity, so rows without one, or with a background-turn stamp, are left to the usual rules. */
export function restatesPriorDoneSegment(
  prior: AgentStatusEntry | undefined,
  next: Pick<AgentStatusEntry, 'state' | 'stateStartedAt' | 'turnEndedAt'>,
  turnCompletedAt: number | undefined
): boolean {
  return (
    prior?.state === 'done' &&
    next.state === 'done' &&
    turnCompletedAt === undefined &&
    next.turnEndedAt !== undefined &&
    prior.turnEndedAt === next.turnEndedAt &&
    prior.stateStartedAt === next.stateStartedAt
  )
}
