import type { OrchestrationDb } from '../orchestration-db'
import type { DispatchContextRow, RunRow } from '../orchestration-records'
import type { WorkerTerminalResourceRow } from '../../terminal-authority/release/worker-terminal-ownership'

export type HotPathProjectionSnapshot = {
  hasAnyDispatchContexts: boolean
  activeDispatches: DispatchContextRow[]
  liveWorkerTerminals: WorkerTerminalResourceRow[]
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
  const liveTerminalRows = hasAnyDispatchContexts
    ? this.db
        .prepare(
          "SELECT * FROM worker_terminal_resources WHERE ownership_state <> 'released' AND release_state <> 'released'"
        )
        .all()
    : []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over worker_terminal_resources matches WorkerTerminalResourceRow.
  const liveWorkerTerminals = liveTerminalRows as WorkerTerminalResourceRow[]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selected columns match the Pick<RunRow, ...> projection.
  const runs = this.db
    .prepare(
      `SELECT id, coordinator_handle, coordinator_orca_session_id,
              coordinator_orca_session_id_generation, consumer_generation
         FROM runs WHERE legacy = 0`
    )
    .all() as HotPathProjectionSnapshot['runs']
  return { hasAnyDispatchContexts, activeDispatches, liveWorkerTerminals, runs }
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
