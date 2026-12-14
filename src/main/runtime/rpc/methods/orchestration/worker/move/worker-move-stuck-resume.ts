import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { isMoveInFlight, MOVE_TO_HERE } from './worker-move-plan'
import { getRemoteDispatch } from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { releaseRemotePlacement } from '../../../../../orchestration/db/remote-owned/remote-placements'
import { getRemotePlacement } from '../../../../../orchestration/db/remote-owned/remote-placement-hold'
import {
  rollBackTaskMove,
  getTaskMoveGeneration
} from '../../../../../orchestration/db/session-archive/session-archive-records'
import { federationLeases, releaseUnstartedResumeLease } from './worker-move-leases'

/** How long an automatic re-placement may run before it is rolled back: past a pool's queue wait
 *  (10 min) and the start's own budget on a pod made for it. */
export const AUTO_REPLACEMENT_DEADLINE_MS = 30 * 60_000

/** Lost Dispatches an automatic resume is re-placing now, each under its own attempt's token. */
export const automaticReplacements = new Map<string, symbol>()

/**
 * Rolls back a re-placement of lost `dispatchId` whose start never answered, so another target can
 * take it: the move goes back to sealed under a new generation (which the stuck one can no longer
 * finish), the reservation it sent is freed, and the lease is free for the next move's claim.
 * `inFlight` also takes one still running here, as does one left running by a restarted process.
 * A start that landed is left alone.
 * Rolls back nothing but the re-placement's own claims: a start the target finishes late is not
 * recorded once the next move reserved the Task elsewhere.
 */
export function rollBackStuckReplacement(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'> & {
    getFederationLeases?: OrcaRuntimeService['getFederationLeases']
  },
  dispatchId: string,
  options: { inFlight: boolean; target?: string }
): boolean {
  const db = runtime.getOrchestrationDb()
  const taskId = getRemoteDispatch(db, dispatchId)?.task_id
  const move = taskId ? getTaskMoveGeneration(db, taskId) : undefined
  if (!taskId || !move || move.current_dispatch_id !== dispatchId || !move.phase) {
    return false
  }
  const running = move.state === 'moving' || move.state === 'resuming'
  // A running row no move here owns was left by a restarted process; nothing else will settle it.
  const rollable = options.inFlight || !isMoveInFlight(taskId)
  if (running ? !rollable || move.phase === 'sealing' : move.state !== 'failed') {
    return false
  }
  // A start sent again to its own target reconciles under its key; a sealed failed one may retarget.
  if (move.phase === 'starting' && move.target === options.target) {
    return false
  }
  if (!running && move.phase !== 'starting') {
    return false
  }
  const placement = getRemotePlacement(db, taskId)
  const sentHere = move.phase === 'starting' && placement?.request_key === move.request_key
  if (sentHere && placement?.state !== 'reserved') {
    return false
  }
  if (!rollBackTaskMove(db, taskId, move.generation, move.operation_id)) {
    return false
  }
  if (sentHere && move.request_key) {
    releaseRemotePlacement(db, taskId, move.request_key)
  }
  if (move.operation_id) {
    releaseUnstartedResumeLease(
      federationLeases(runtime),
      dispatchId,
      move.operation_id,
      new Date().toISOString()
    )
  }
  console.warn('[orchestration] rolled back a re-placement that never settled', {
    dispatchId,
    target: move.target
  })
  return true
}

/** A person's --lost wins over an automatic resume that hangs, or whose start never answered. */
export async function takeOverStuckReplacement(
  runtime: OrcaRuntimeService,
  params: { dispatch: string; to: string }
): Promise<void> {
  const target =
    params.to === MOVE_TO_HERE
      ? MOVE_TO_HERE
      : (await runtime.resolveOrchestrationWorkerServer(params.to)).environmentId
  rollBackStuckReplacement(runtime, params.dispatch, {
    inFlight: automaticReplacements.has(params.dispatch),
    target
  })
}

/**
 * One automatic re-placement, rolled back when it has not settled by its deadline (a start the
 * target never answers), so the next server, a later try or a person's --lost can take the worker.
 */
export async function replaceWithinDeadline(
  runtime: OrcaRuntimeService,
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void },
  move: { dispatchId: string; target: string; from: string }
): Promise<void> {
  // Loaded on use: the move pulls in the whole start path.
  const { moveWorker } = await import('./worker-move')
  const { dispatchId, target } = move
  const token = Symbol(dispatchId)
  automaticReplacements.set(dispatchId, token)
  const done = () => {
    if (automaticReplacements.get(dispatchId) === token) {
      automaticReplacements.delete(dispatchId)
    }
  }
  const moving = moveWorker(
    { dispatch: dispatchId, to: target, from: move.from },
    { runtime },
    'resuming'
  ).finally(done)
  let overdue: (error: Error) => void = () => {}
  const deadline = new Promise<never>((_resolve, reject) => {
    overdue = reject
  })
  const timer = setTimer(() => {
    // Only this attempt's own claims: a person's --lost may have taken the worker meanwhile.
    if (automaticReplacements.get(dispatchId) === token) {
      rollBackStuckReplacement(runtime, dispatchId, { inFlight: true })
      done()
    }
    overdue(new Error(`its start on ${target} did not settle in time and was rolled back`))
  }, AUTO_REPLACEMENT_DEADLINE_MS)
  // The stuck attempt may still fail later; its failure was already counted.
  moving.catch(() => {})
  try {
    await Promise.race([moving, deadline])
  } finally {
    timer.cancel()
  }
}

/** Throws when the move was rolled back while it ran (its row no longer took the change). */
export function requireOwnMove(stillOwn: boolean, params: { dispatch: string }): void {
  if (!stillOwn) {
    throw new OrchestrationError(
      'move_in_progress',
      `This move of Dispatch ${params.dispatch} was rolled back while it ran; another move carries the worker now.`
    )
  }
}
