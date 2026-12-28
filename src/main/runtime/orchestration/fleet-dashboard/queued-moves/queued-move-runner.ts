import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { AgentMailPart } from '../../mailbox/agent-mail-part'
import { OrchestrationError } from '../../orchestration-error'
import {
  clearQueuedMove,
  listQueuedMoves,
  startQueuedMove,
  unstartAllQueuedMoves,
  unstartQueuedMove,
  type QueuedMove
} from '../../db/fleet/queued-move-store'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { moveWorker } from '../../../rpc/methods/orchestration/worker/move/worker-move'
import {
  currentDispatchOf,
  describeSource,
  sourceName,
  type MoveSource
} from '../../../rpc/methods/orchestration/worker/move/worker-move-plan'
import { isFleetDashboardOn } from '../fleet-dashboard-switch'
import { noteFleetChanged } from '../fleet-event-bus'
import { noticeQueuedMoveFailed } from './queued-move-notice'

/** A worker still in its turn is looked at again after this long. */
export const QUEUED_MOVE_RETRY_MS = 15_000
/** Moves under way at once: each copies a turn archive. */
const CONCURRENCY = 3
/** Answers that only mean "not at a turn end yet". */
const NOT_YET = new Set(['worker_busy'])
/** Answers that may clear on their own (a seal still finishing there, a slow host), a few times. */
const TRANSIENT = new Set(['move_in_progress', 'timeout', 'request_timeout', 'remote_timeout'])
export const QUEUED_MOVE_TRANSIENT_TRIES = 5

export type QueuedMoveOutcome = 'moved' | 'waiting' | 'failed'

export type QueuedMoveDeps = {
  /** The move itself; the runner passes moveWorker. */
  move: (move: QueuedMove) => Promise<unknown>
}

/** What one look at a queued move reads and tells. */
export type QueuedMoveRuntime = {
  parts: { orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'> }
} & {
  parts: { mail: Pick<AgentMailPart, 'notifyMessageArrived'> }
}

/** Per ask: a newer ask for the same worker starts its own count. */
const transientTries = new Map<string, number>()

function askKey(move: QueuedMove): string {
  return `${move.dispatchId}\u0000${move.requestedAt}`
}

function fail(
  runtime: QueuedMoveRuntime,
  move: QueuedMove,
  source: { environmentId: string | null; name: string | null },
  reason: string
): QueuedMoveOutcome {
  // Only this ask: a newer one queued meanwhile is its own.
  if (
    clearQueuedMove(
      runtime.parts.orchestration.getOrchestrationDb(),
      move.dispatchId,
      move.requestedAt
    )
  ) {
    noticeQueuedMoveFailed(runtime, move, source, reason)
  }
  transientTries.delete(askKey(move))
  return 'failed'
}

/** A worker here whose Dispatch settled (done, failed, stopped) is not moved: that would restart it. */
function isOpenHere(runtime: QueuedMoveRuntime, source: MoveSource, move: QueuedMove): boolean {
  if (source.environmentId !== null) {
    return true
  }
  const status = runtime.parts.orchestration
    .getOrchestrationDb()
    .dispatches.getDispatchContextById(move.dispatchId)?.status
  return status === 'pending' || status === 'dispatched'
}

/** One look at a queued move: run it when its worker rests, keep it while the turn goes on,
 *  drop it (and say why) once it cannot run. Never asks again after a refusal. */
export async function tryQueuedMove(
  runtime: QueuedMoveRuntime,
  move: QueuedMove,
  deps: QueuedMoveDeps
): Promise<QueuedMoveOutcome> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  let source: MoveSource
  try {
    source = describeSource(runtime, move.dispatchId)
  } catch {
    return fail(runtime, move, { environmentId: null, name: null }, 'the worker is gone.')
  }
  const from = { environmentId: source.environmentId, name: sourceName(runtime, source) }
  if (
    currentDispatchOf(runtime, source) !== move.dispatchId ||
    !isOpenHere(runtime, source, move)
  ) {
    return fail(runtime, move, from, 'the worker ended or was moved before its turn did.')
  }
  // A worker here tells its turns itself: no seal is asked for while it still works.
  if (
    source.environmentId === null &&
    readWorkerPresence(db, move.dispatchId)?.presence === 'working'
  ) {
    return 'waiting'
  }
  // From here a cancel or a newer ask is refused: this ask is the one that runs.
  if (!startQueuedMove(db, move.dispatchId, move.requestedAt)) {
    return 'waiting'
  }
  noteFleetChanged()
  try {
    await deps.move(move)
  } catch (error) {
    const code = error instanceof OrchestrationError ? error.code : null
    const tries = (transientTries.get(askKey(move)) ?? 0) + 1
    const again =
      code !== null &&
      (NOT_YET.has(code) || (TRANSIENT.has(code) && tries < QUEUED_MOVE_TRANSIENT_TRIES))
    if (again) {
      if (!NOT_YET.has(code)) {
        transientTries.set(askKey(move), tries)
      }
      unstartQueuedMove(db, move.dispatchId, move.requestedAt)
      return 'waiting'
    }
    return fail(runtime, move, from, errorMessage(error))
  }
  clearQueuedMove(db, move.dispatchId, move.requestedAt)
  transientTries.delete(askKey(move))
  return 'moved'
}

function runQueuedMove(runtime: OrcaRuntimeService, move: QueuedMove): Promise<unknown> {
  return moveWorker(
    {
      dispatch: move.dispatchId,
      to: move.to,
      from: move.requestedBy,
      ...(move.repo ? { repo: move.repo } : {})
    },
    { runtime },
    'moving'
  )
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

const running = new WeakSet<OrcaRuntimeService>()

/** Runs every queued move at its worker's next rest, a few at a time; stops when none is left, or
 *  once the Fleet switch is off and the moves under way settled (the rest wait for it to be back). */
export async function runQueuedMoves(runtime: OrcaRuntimeService): Promise<void> {
  if (running.has(runtime)) {
    return
  }
  running.add(runtime)
  unstartAllQueuedMoves(runtime.parts.orchestration.getOrchestrationDb())
  const nextTry = new Map<string, number>()
  const inFlight = new Map<string, Promise<void>>()
  try {
    for (;;) {
      // Fleet off: start nothing new, but see moves under way settle first, so their running
      // marks hold until they clear their own rows and a later runner never starts them twice.
      const on = isFleetDashboardOn(runtime)
      const queued = on ? listQueuedMoves(runtime.parts.orchestration.getOrchestrationDb()) : []
      if (queued.length === 0 && inFlight.size === 0) {
        return
      }
      const now = Date.now()
      for (const move of queued) {
        if (
          inFlight.has(move.dispatchId) ||
          inFlight.size >= CONCURRENCY ||
          (nextTry.get(move.dispatchId) ?? 0) > now
        ) {
          continue
        }
        const step = tryQueuedMove(runtime, move, { move: (m) => runQueuedMove(runtime, m) })
          .then((outcome) => {
            if (outcome === 'waiting') {
              nextTry.set(move.dispatchId, Date.now() + QUEUED_MOVE_RETRY_MS)
            } else {
              nextTry.delete(move.dispatchId)
              noteFleetChanged()
            }
          })
          .catch((error: unknown) => console.warn('[fleet] a queued move step failed', error))
          .finally(() => inFlight.delete(move.dispatchId))
        inFlight.set(move.dispatchId, step)
      }
      await Promise.race([...inFlight.values(), sleep(QUEUED_MOVE_RETRY_MS / 3)])
    }
  } finally {
    running.delete(runtime)
  }
}

/** After a restart or with Fleet back on: queued moves carry on. */
export function resumeQueuedMoves(runtime: OrcaRuntimeService): void {
  try {
    if (listQueuedMoves(runtime.parts.orchestration.getOrchestrationDb()).length > 0) {
      void runQueuedMoves(runtime)
    }
  } catch (error) {
    console.warn('[fleet] could not resume queued moves', error)
  }
}
