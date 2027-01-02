import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  moveWorker,
  type WorkerMoveCaller
} from '../../rpc/methods/orchestration/worker/move/worker-move'
import {
  describeSource,
  MOVE_TO_HERE
} from '../../rpc/methods/orchestration/worker/move/worker-move-plan'
import { moveCallerForTask } from '../../rpc/methods/orchestration/worker/move/resume-candidates'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'
import { OrchestrationError } from '../orchestration-error'
import { readServerLease } from '../db/federation/federation-lease-store'
import { drainingHostIds } from '../db/hosts/host-drain-store'
import { noteFleetChanged } from './fleet-event-bus'
import {
  cancelQueuedMove,
  moveOrQueue,
  startQueuedMoveRunner
} from './queued-moves/queued-move-queue'
import { continueWorkerOnAccount } from '../worker-accounts/worker-account-continue'
import { fleetHostId, requireFleetOwner, type FleetActionContext } from './fleet-owner-gate'

const FLEET_MOVE_CALLER = 'orca:fleet-dashboard'

/** The owner marks a host as about to go away (its silence then means away), or back. */
export async function setFleetHostAway(
  runtime: OrcaRuntimeService,
  params: { host: string; expected: boolean },
  ctx: FleetActionContext
): Promise<{ environmentId: string; awayExpected: boolean }> {
  requireFleetOwner(ctx, params.expected ? 'Marking a host away' : 'Marking a host back')
  const environmentId = await fleetHostId(runtime, params.host)
  if (environmentId === COORDINATOR_HOST_ID) {
    throw new OrchestrationError(
      'invalid_argument',
      'This coordinator cannot be marked away from itself. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const lease = runtime.parts.orchestration
    .getFederationLeases()
    .setAwayExpected(environmentId, params.expected)
  noteFleetChanged()
  return { environmentId, awayExpected: lease.awayExpected }
}

/** Moves one worker now when it rests, else at its turn end, started as its Run's coordinator. */
export async function moveFleetWorker(
  ctx: WorkerMoveCaller & FleetActionContext,
  params: { dispatch: string; to: string }
): Promise<unknown> {
  requireFleetOwner(ctx, 'Moving a worker')
  const { taskId } = describeSource(ctx.runtime, params.dispatch)
  await refuseUnfitTarget(ctx.runtime, params.to)
  const to = params.to === COORDINATOR_HOST_ID ? MOVE_TO_HERE : params.to
  const from = moveCallerForTask(ctx.runtime, taskId, FLEET_MOVE_CALLER)
  const move = { dispatch: params.dispatch, to, from }
  // A worker in a turn is queued for the turn's end instead of refused.
  const result = await moveOrQueue(ctx.runtime, move, {
    run: () => moveWorker(move, ctx, 'moving'),
    // A person, checked above.
    authorize: () => {},
    startRunner: () => startQueuedMoveRunner(ctx.runtime)
  })
  noteFleetChanged()
  return result
}

/** The owner drops a move queued for a worker's turn end. */
export function cancelFleetWorkerMove(
  ctx: WorkerMoveCaller & FleetActionContext,
  params: { dispatch: string }
): ReturnType<typeof cancelQueuedMove> {
  requireFleetOwner(ctx, 'Cancelling a queued move')
  return cancelQueuedMove(ctx.runtime, params.dispatch)
}

/** The owner resumes a worker its account's usage limit stopped on another saved account. */
export async function continueFleetWorkerOn(
  ctx: WorkerMoveCaller & FleetActionContext,
  params: { dispatch: string; account: string }
): Promise<{ state: string }> {
  requireFleetOwner(ctx, 'Continuing a worker on another account')
  const result = await continueWorkerOnAccount(ctx.runtime, params)
  noteFleetChanged()
  return result
}

/** A move goes only where placement would send work: never to a draining host or one that is
 *  not live. */
async function refuseUnfitTarget(runtime: OrcaRuntimeService, host: string): Promise<void> {
  const environmentId = await fleetHostId(runtime, host)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const state =
    environmentId === COORDINATOR_HOST_ID
      ? null
      : (readServerLease(db, environmentId)?.state ?? null)
  const why = drainingHostIds(db).has(environmentId)
    ? 'is draining'
    : state !== null && state !== 'live'
      ? `is ${state}`
      : null
  if (why) {
    throw new OrchestrationError(
      'placement_refused',
      `${host} ${why}, so no worker is moved there. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}
