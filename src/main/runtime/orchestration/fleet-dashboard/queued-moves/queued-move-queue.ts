import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../orchestration-error'
import { clearQueuedMove, getQueuedMove, putQueuedMove } from '../../db/fleet/queued-move-store'
import {
  describeSource,
  MOVE_TO_HERE
} from '../../../rpc/methods/orchestration/worker/move/worker-move-plan'
import {
  moveCallerForTask,
  type ResumeHost
} from '../../../rpc/methods/orchestration/worker/move/resume-candidates'
import { isFleetDashboardOn, type FleetSwitchHost } from '../fleet-dashboard-switch'
import { noteFleetChanged } from '../fleet-event-bus'
import { foreseeQueuedMoveFailure } from './queued-move-precheck'

const QUEUED_MOVE_CALLER = 'orca:queued-move'

function alreadyMoving(dispatchId: string, toName: string): OrchestrationError {
  return new OrchestrationError(
    'move_in_progress',
    `Dispatch ${dispatchId} is already moving to ${toName}; it cannot be cancelled or replaced now. No effects were applied.`,
    { effectsApplied: false }
  )
}

/** The answer to a move asked for while the worker is in a turn. */
export type QueuedMoveReceipt = {
  queued: true
  dispatchId: string
  to: string
  toName: string
  /** A move already queued for the Dispatch was replaced by this one. */
  replaced: boolean
  /** What may make it fail at the turn's end, found now. */
  warning: string | null
  message: string
}

/** What queueing reads: the database, the target's pairing, placement and the Fleet switch. */
export type QueueRuntime = ResumeHost & {
  parts: {
    orchestration: Pick<
      OrcaRuntimeService['parts']['orchestration'],
      'resolveOrchestrationWorkerServer'
    >
  }
} & FleetSwitchHost

export type QueueableMove = {
  dispatch: string
  to: string
  from: string
  repo?: string
  force?: boolean
  lost?: boolean
}

/**
 * Runs the move now when the worker rests; when it is in a turn, queues it for the turn's end
 * instead of refusing. `force` cuts the turn as before, a lost worker is never queued, and with
 * the Fleet switch off the refusal stands as it always did.
 */
export async function moveOrQueue(
  runtime: QueueRuntime,
  params: QueueableMove,
  steps: {
    run: () => Promise<unknown>
    /** Throws unless the caller may have this move run later without its own evidence. */
    authorize: () => void
    startRunner: () => void
  }
): Promise<unknown> {
  const { run } = steps
  if (params.force === true || params.lost === true || !isFleetDashboardOn(runtime)) {
    return run()
  }
  try {
    const result = await run()
    // Moved now: an older ask queued for this worker has nothing left to do.
    if (clearQueuedMove(runtime.parts.orchestration.getOrchestrationDb(), params.dispatch)) {
      noteFleetChanged()
    }
    return result
  } catch (error) {
    if (!(error instanceof OrchestrationError) || error.code !== 'worker_busy') {
      throw error
    }
    steps.authorize()
    const receipt = await queueMove(runtime, params)
    steps.startRunner()
    return receipt
  }
}

/** Starts the runner that moves queued workers at their turn ends (once per runtime). */
export function startQueuedMoveRunner(runtime: OrcaRuntimeService): void {
  void import('./queued-move-runner')
    .then(({ runQueuedMoves }) => runQueuedMoves(runtime))
    .catch((error: unknown) => console.warn('[fleet] queued moves did not start', error))
}

async function queueMove(runtime: QueueRuntime, params: QueueableMove): Promise<QueuedMoveReceipt> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const source = describeSource(runtime, params.dispatch)
  const target =
    params.to === MOVE_TO_HERE
      ? null
      : await runtime.parts.orchestration.resolveOrchestrationWorkerServer(params.to)
  const toName = target?.name ?? MOVE_TO_HERE
  const warning = await foreseeQueuedMoveFailure(runtime, source, params.dispatch, target)
  const before = getQueuedMove(db, params.dispatch)
  if (before?.startedAt) {
    throw alreadyMoving(params.dispatch, before.toName)
  }
  const stored = putQueuedMove(db, {
    dispatchId: params.dispatch,
    taskId: source.taskId,
    to: params.to,
    toName,
    repo: params.repo ?? null,
    // The caller was checked against the Run; replayed later as the Run's coordinator, as drains
    // and auto-resume do, so a coordinator handover since then still owns it.
    requestedBy: moveCallerForTask(runtime, source.taskId, QUEUED_MOVE_CALLER),
    warning
  })
  if (!stored) {
    throw alreadyMoving(params.dispatch, getQueuedMove(db, params.dispatch)?.toName ?? toName)
  }
  noteFleetChanged()
  return {
    queued: true,
    dispatchId: params.dispatch,
    to: params.to,
    toName,
    replaced: before !== null,
    warning,
    message: `Queued: moves to ${toName} when the current turn ends.${warning ? ` Warning: ${warning}.` : ''}`
  }
}

/** Drops the move queued for a Dispatch; refused when none is queued or it is already running. */
export function cancelQueuedMove(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  },
  dispatchId: string
): { cancelled: true; dispatchId: string; to: string } {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const queued = getQueuedMove(db, dispatchId)
  if (queued?.startedAt) {
    throw alreadyMoving(dispatchId, queued.toName)
  }
  if (!queued || !clearQueuedMove(db, dispatchId)) {
    throw new OrchestrationError(
      'invalid_argument',
      `Dispatch ${dispatchId} has no queued move. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  noteFleetChanged()
  return { cancelled: true, dispatchId, to: queued.toName }
}
