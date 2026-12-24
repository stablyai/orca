import type { OrchestrationDb } from '../db/orchestration-db'

/** Another runtime holds, or took over, this Run's scheduler; the Run is still alive there. */
export class SchedulerLeaseLost extends Error {}

/** Claim (first tick) or renew (every later tick) the Run's scheduler lease, or throw. */
export function holdSchedulerLease(
  db: OrchestrationDb,
  runId: string,
  owner: string,
  renew: boolean
): void {
  const held = renew
    ? db.renewCoordinatorRunScheduler(runId, owner)
    : db.claimCoordinatorRunScheduler(runId, owner)
  if (!held) {
    throw new SchedulerLeaseLost(
      `Coordinator scheduler lease ${renew ? 'was lost' : 'is held'} for Run ${runId}`
    )
  }
}
