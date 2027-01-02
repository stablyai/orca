import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { listHostDrains, setDrainWorker } from '../db/hosts/host-drain-store'
import { OrchestrationError } from '../orchestration-error'
import { moveWorker } from '../../rpc/methods/orchestration/worker/move/worker-move'
import {
  moveCallerForTask,
  resumeCandidates
} from '../../rpc/methods/orchestration/worker/move/resume-candidates'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'
import { noteFleetChanged } from './fleet-event-bus'
import { listFleetHostWorkers } from './fleet-host-workers'
import { isFleetDashboardOn } from './fleet-dashboard-switch'

const DRAIN_CALLER = 'orca:host-drain'
/** Moves under way at once per host: each copies a turn archive, so a few, not all. */
export const DRAIN_CONCURRENCY = 3
/** A worker still in a turn is asked again after this long. */
export const DRAIN_RETRY_MS = 20_000
/** A worker whose turn has not ended this long after the drain began is left to the owner. */
export const DRAIN_TURN_DEADLINE_MS = 30 * 60_000

/** Refusals that only mean "not at a turn end yet": the worker stays queued. */
// move_in_progress: a seal that timed out here may still be finishing there; asking again
// continues that move's generation.
const NOT_YET = new Set([
  'worker_busy',
  'move_in_progress',
  'timeout',
  'request_timeout',
  'remote_timeout'
])

/** Where the worker would go now (`here` is this coordinator), or null when nothing fits. */
export async function drainTarget(
  runtime: OrcaRuntimeService,
  environmentId: string,
  dispatchId: string,
  taskId: string | null
): Promise<string | null> {
  if (!taskId) {
    return null
  }
  const candidates = await resumeCandidates(runtime, {
    kind: 'dispatch_lost',
    dispatchId,
    taskId,
    environmentId
  })
  const self = environmentId === COORDINATOR_HOST_ID ? 'here' : environmentId
  return candidates.find((candidate) => candidate !== self) ?? null
}

type Outcome = 'moved' | 'failed' | 'retry'

async function moveOne(
  runtime: OrcaRuntimeService,
  environmentId: string,
  dispatchId: string
): Promise<Outcome> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const worker = listFleetHostWorkers(db, environmentId).find((w) => w.dispatchId === dispatchId)
  if (!worker?.taskId) {
    setDrainWorker(db, environmentId, dispatchId, 'moved', 'ended before it was moved')
    return 'moved'
  }
  const to = await drainTarget(runtime, environmentId, dispatchId, worker.taskId)
  if (!to) {
    setDrainWorker(db, environmentId, dispatchId, 'failed', 'no other live host fits it now')
    return 'failed'
  }
  setDrainWorker(db, environmentId, dispatchId, 'moving')
  noteFleetChanged()
  try {
    const from = moveCallerForTask(runtime, worker.taskId, DRAIN_CALLER)
    await moveWorker({ dispatch: dispatchId, to, from }, { runtime }, 'moving')
    setDrainWorker(db, environmentId, dispatchId, 'moved')
    return 'moved'
  } catch (error) {
    if (error instanceof OrchestrationError && NOT_YET.has(error.code)) {
      setDrainWorker(db, environmentId, dispatchId, 'waiting_for_turn', 'in a turn; asked again')
      return 'retry'
    }
    const reason = errorMessage(error)
    setDrainWorker(db, environmentId, dispatchId, 'failed', reason.slice(0, 240))
    return 'failed'
  }
}

const running = new Set<string>()

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

/** Moves a draining host's workers, a few at a time, each at its own turn end; a worker still in
 *  a turn is asked again until the deadline. Stops when nothing is left or the host is undrained. */
export async function runDrain(runtime: OrcaRuntimeService, environmentId: string): Promise<void> {
  if (running.has(environmentId)) {
    return
  }
  running.add(environmentId)
  const nextTry = new Map<string, number>()
  const inFlight = new Map<string, Promise<void>>()
  try {
    for (;;) {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      const drain = listHostDrains(db).get(environmentId)
      // Turned off, drains stop moving workers; the flag waits for Fleet to come back or an undrain.
      if (!drain || !isFleetDashboardOn(runtime)) {
        return
      }
      const deadline = Date.parse(drain.since) + DRAIN_TURN_DEADLINE_MS
      const queued = drain.workers.filter(
        (w) =>
          (w.state === 'waiting_for_turn' || w.state === 'moving') && !inFlight.has(w.dispatchId)
      )
      if (queued.length === 0 && inFlight.size === 0) {
        return
      }
      const now = Date.now()
      for (const worker of queued) {
        if (now > deadline) {
          setDrainWorker(
            db,
            environmentId,
            worker.dispatchId,
            'failed',
            'no turn end within 30 min'
          )
          continue
        }
        if (inFlight.size >= DRAIN_CONCURRENCY || (nextTry.get(worker.dispatchId) ?? 0) > now) {
          continue
        }
        const step = moveOne(runtime, environmentId, worker.dispatchId)
          .then((outcome) => {
            if (outcome === 'retry') {
              nextTry.set(worker.dispatchId, Date.now() + DRAIN_RETRY_MS)
            }
          })
          .catch((error: unknown) => console.warn('[fleet] drain step failed', error))
          .finally(() => {
            inFlight.delete(worker.dispatchId)
            noteFleetChanged()
          })
        inFlight.set(worker.dispatchId, step)
      }
      await Promise.race([...inFlight.values(), sleep(DRAIN_RETRY_MS / 4)])
    }
  } finally {
    running.delete(environmentId)
  }
}

/** After a restart: drains with workers still to move carry on. */
export function resumeHostDrains(runtime: OrcaRuntimeService): void {
  try {
    for (const [environmentId, drain] of listHostDrains(
      runtime.parts.orchestration.getOrchestrationDb()
    )) {
      if (drain.workers.some((w) => w.state === 'waiting_for_turn' || w.state === 'moving')) {
        void runDrain(runtime, environmentId)
      }
    }
  } catch (error) {
    console.warn('[fleet] could not resume host drains', error)
  }
}
