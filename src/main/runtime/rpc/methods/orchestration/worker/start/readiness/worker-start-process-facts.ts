import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'

/** Runtime-observed process facts for a starting worker's dispatch, recorded from real readiness
 *  and exit events in the start wait (placed-worker-readiness.ts and worker-start-background-readiness.ts
 *  are the only callers). These are additive evidence a projection can settle from — never success
 *  facts: the worker's own accepted report stays the strongest outcome evidence, and a finished
 *  process turn without a report still projects finished_unverified, not succeeded.
 *  Writes are best-effort: a fact that cannot be recorded warns and lets the start settle on its
 *  own production path, because the dispatch state machine does not depend on these rows. */

export type WorkerStartProcessObservation =
  | { kind: 'ready'; ptyId: () => string | null }
  | { kind: 'exit'; ptyId: () => string | null }

const nextSequence = (db: OrchestrationDb, dispatchId: string): number => {
  const row = db.db
    .prepare(
      'SELECT MAX(sequence) AS sequence FROM attempt_observation_facts WHERE dispatch_id = ?'
    )
    .get(dispatchId) as { sequence: number | null }
  return (row.sequence ?? -1) + 1
}

/** One idempotent fact per kind per dispatch: a replayed start wait (or a re-entrant wait after a
 *  restart) writes the same rows again instead of duplicating evidence. */
export function noteWorkerStartProcessObservation(args: {
  db: OrchestrationDb
  dispatchId: string
  /** Passed whole so the runtime id is read inside the best-effort guard, never at a call site. */
  runtime: Pick<OrcaRuntimeService, 'getRuntimeId'>
  /** The ptyId resolver runs inside the guard: a bare-test runtime throws runtime_unavailable
   *  from getTerminalPtyIdForHandle, and that must never escape into the start's own path. */
  observation: WorkerStartProcessObservation
}): void {
  const { db, dispatchId, runtime, observation } = args
  try {
    const runtimeId = runtime.getRuntimeId()
    // The ptyId is enrichment, not the evidence: a pane query that throws (runtime_unavailable on a
    // bare-test runtime) degrades to no pty id but must not lose the fact or escape the guard.
    let ptyId: string | null = null
    try {
      ptyId = observation.ptyId()
    } catch {
      ptyId = null
    }
    const base = {
      dispatchId,
      sequence: nextSequence(db, dispatchId),
      authorityId: `runtime:${runtimeId}`,
      authorityClock: 'home' as const,
      sourceObservedAt: null,
      executionReceivedAt: null,
      homeReceivedAt: Date.now()
    }
    if (observation.kind === 'ready') {
      db.recordAttemptObservation({
        ...base,
        id: `worker-start-liveness:${dispatchId}`,
        facet: 'liveness',
        payload: { status: 'live', ptyIds: ptyId ? [ptyId] : [] }
      })
    } else {
      db.recordAttemptObservation({
        ...base,
        id: `worker-start-exit:${dispatchId}`,
        facet: 'process_turn',
        payload: { process: 'stopped', turn: 'finished' }
      })
    }
  } catch (error) {
    console.warn(
      '[orchestration] could not record a worker start process fact',
      dispatchId,
      observation.kind,
      error
    )
  }
}
