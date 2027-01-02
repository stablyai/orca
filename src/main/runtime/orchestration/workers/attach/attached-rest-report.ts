import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { observeWorker, reconsiderWorkerRest } from '../turn-stops/worker-presence-report'
import type { WorkerTurnStopReportDeps } from '../turn-stops/worker-turn-stop-report'

const STOPPED_WITH_PARENT = 'attached-parent-ended'

/** An idle turn held while its parent worker ran, never decided: what it rested on. */
function heldIdleRest(
  db: Parameters<typeof readWorkerPresence>[0],
  dispatchId: string
): { from: string; lastOutput?: string } | null {
  const row = readWorkerPresence(db, dispatchId)
  if (!row?.report || row.presence === 'gone' || (row.reportedGeneration ?? 0) >= row.generation) {
    return null
  }
  try {
    const rest: unknown = JSON.parse(row.report)
    if (
      typeof rest !== 'object' ||
      rest === null ||
      !('reason' in rest) ||
      rest.reason !== 'finished' ||
      !('from' in rest) ||
      typeof rest.from !== 'string'
    ) {
      return null
    }
    const lastOutput =
      'lastOutput' in rest && typeof rest.lastOutput === 'string' ? rest.lastOutput : undefined
    return { from: rest.from, lastOutput }
  } catch {
    return null
  }
}

/** Decides an attached agent's held idle turn once its parent worker ended: still open, as any rest;
 *  stopped with its parent, as a worker gone without reporting, so the coordinator is never told
 *  its Dispatch is open. */
export function decideAttachedRest(dispatchId: string, deps: WorkerTurnStopReportDeps): void {
  const db = deps.getDb()
  const dispatch = db?.dispatches.getDispatchContextById(dispatchId)
  if (!db || !dispatch) {
    return
  }
  try {
    if (dispatch.status === 'pending' || dispatch.status === 'dispatched') {
      reconsiderWorkerRest(db, dispatchId, deps)
      return
    }
    const settled = dispatch.status
    const rest = heldIdleRest(db, dispatchId)
    if (!rest || (settled !== 'failed' && settled !== 'circuit_broken')) {
      return
    }
    observeWorker(
      db,
      { kind: 'local', dispatch },
      {
        presence: 'gone',
        fence: STOPPED_WITH_PARENT,
        legacyStopKey: STOPPED_WITH_PARENT,
        gone: {
          from: rest.from,
          reason: 'exited',
          cause: 'Orca stopped it when the worker it was attached to ended',
          lastOutput: rest.lastOutput
        },
        // Its stop already settled the Dispatch.
        settle: () => settled
      },
      deps
    )
  } catch (error) {
    console.warn('[orchestration] deciding an attached agent rest failed', dispatchId, error)
  }
}
