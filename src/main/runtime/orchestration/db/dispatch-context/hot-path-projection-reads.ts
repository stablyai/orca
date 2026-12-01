import { STRUCTURED_WORKER_HANDLE_PREFIX } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import type { OrchestrationDb } from '../orchestration-db'
import type { DispatchContextRow, RunRow } from '../orchestration-records'
import type { WorkerTerminalResourceRow } from '../../terminal-authority/release/worker-terminal-ownership'

export type HotPathProjectionSnapshot = {
  hasAnyDispatchContexts: boolean
  activeDispatches: DispatchContextRow[]
  workerTerminals: WorkerTerminalResourceRow[]
  recordedStructuredSessions: Array<{ dispatchId: string; sessionId: string }>
  runs: Pick<
    RunRow,
    | 'id'
    | 'coordinator_handle'
    | 'coordinator_orca_session_id'
    | 'coordinator_orca_session_id_generation'
    | 'consumer_generation'
  >[]
}

export type HotPathDispatchDelta = {
  dispatch: DispatchContextRow | null
  terminal: WorkerTerminalResourceRow | null
}

const STRUCTURED_PREFIX_LIKE = `${STRUCTURED_WORKER_HANDLE_PREFIX}%`

/** Reads the compact live subset needed to seed the in-memory hot-path projection once on DB attach. */
export function readHotPathProjectionSnapshot(this: OrchestrationDb): HotPathProjectionSnapshot {
  const hasAnyDispatchContexts = this.hasAnyDispatchContexts()
  const activeDispatchesRows = hasAnyDispatchContexts
    ? this.db
        .prepare("SELECT * FROM dispatch_contexts WHERE status IN ('pending', 'dispatched')")
        .all()
    : []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over dispatch_contexts matches DispatchContextRow.
  const activeDispatches = activeDispatchesRows as DispatchContextRow[]
  // Retain released structured-worker rows so custody checks see 'released' rather than missing.
  const terminalRows = hasAnyDispatchContexts
    ? this.db
        .prepare(
          `SELECT * FROM worker_terminal_resources
            WHERE (ownership_state <> 'released' AND release_state <> 'released')
               OR terminal_handle LIKE ?`
        )
        .all(STRUCTURED_PREFIX_LIKE)
    : []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over worker_terminal_resources matches WorkerTerminalResourceRow.
  const workerTerminals = terminalRows as WorkerTerminalResourceRow[]
  const recordedStructuredSessions = hasAnyDispatchContexts
    ? this.db
        .prepare(
          `SELECT id AS dispatch_id, assignee_orca_session_id AS session_id FROM dispatch_contexts
            WHERE assignee_orca_session_id IS NOT NULL AND assignee_handle LIKE ?`
        )
        .all(STRUCTURED_PREFIX_LIKE)
        .map((row) => ({
          dispatchId: String(row.dispatch_id),
          sessionId: String(row.session_id)
        }))
    : []
  // Only non-legacy Runs whose coordinator can be a chat or structured worker affect isChatMailbox.
  const runRows = this.db
    .prepare(
      `SELECT id, coordinator_handle, coordinator_orca_session_id,
              coordinator_orca_session_id_generation, consumer_generation
         FROM runs
        WHERE legacy = 0
          AND ((coordinator_handle IS NULL AND coordinator_orca_session_id IS NOT NULL)
               OR coordinator_handle LIKE ?)`
    )
    .all(STRUCTURED_PREFIX_LIKE)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selected columns match the Pick<RunRow, ...> projection.
  const runs = runRows as HotPathProjectionSnapshot['runs']
  return {
    hasAnyDispatchContexts,
    activeDispatches,
    workerTerminals,
    recordedStructuredSessions,
    runs
  }
}

/** Keyed O(1) delta read for one dispatch after a post-commit workerStatus event. */
export function readHotPathDispatchDelta(
  this: OrchestrationDb,
  dispatchId: string
): HotPathDispatchDelta {
  const dispatch = this.getDispatchContextById(dispatchId) ?? null
  const terminal = this.getWorkerTerminalResourceByOwner(dispatchId) ?? null
  return { dispatch, terminal }
}

export type HotPathProjectionReadMethods = {
  readHotPathProjectionSnapshot: typeof readHotPathProjectionSnapshot
  readHotPathDispatchDelta: typeof readHotPathDispatchDelta
}

export function attachHotPathProjectionReads(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    readHotPathProjectionSnapshot,
    readHotPathDispatchDelta
  })
}
