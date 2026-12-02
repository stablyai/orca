import type { WorkerTerminalReleaseRuntime } from './worker-terminal-release-runtime'
import {
  isMintedPtyIncarnation,
  type WorkerTerminalHostInventory
} from './worker-terminal-process-liveness'
import {
  KEPT_OPEN_WORKER_TERMINAL_SQL,
  type WorkerTerminalResourceRow
} from './worker-terminal-ownership'
import { WORKER_TERMINAL_RESOURCE_COLUMN_LIST } from '../../db/row-column-lists'
import { noticeKeptOpenWorkerTerminalLost } from '../../workers/reports/kept-open-worker-terminal-loss'

/** Run after a terminal inventory: a kept-open worker whose process did not survive a restart is told to its coordinator once. */
export async function noticeLostKeptOpenWorkerTerminals(
  runtime: WorkerTerminalReleaseRuntime,
  stopped: () => boolean
): Promise<void> {
  const db = runtime.getExistingOrchestrationDb()
  if (!db) {
    return
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list names every column of the row type.
  const kept = db.db
    .prepare(
      `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST} FROM worker_terminal_resources
        WHERE ${KEPT_OPEN_WORKER_TERMINAL_SQL} AND ownership_state = 'owned'`
    )
    .all() as WorkerTerminalResourceRow[]
  const inventories = new Map<string, Promise<WorkerTerminalHostInventory | null>>()
  for (const resource of kept) {
    const processIncarnation = resource.process_incarnation
    // A chat worker has no terminal to lose; a slept one stopped on purpose and wakes in place.
    if (
      stopped() ||
      !processIncarnation ||
      !isMintedPtyIncarnation(processIncarnation) ||
      (resource.pane_key && runtime.paneHasSleepRecord(resource.pane_key))
    ) {
      continue
    }
    const liveness = await runtime
      .inspectTerminalProcessIncarnationLiveness(
        processIncarnation,
        resource.host_scope,
        inventories
      )
      .catch(() => 'unverifiable' as const)
    if (liveness === 'exited' && !stopped()) {
      const current = db.getWorkerTerminalResource(resource.id)
      if (current?.process_incarnation === processIncarnation) {
        noticeKeptOpenWorkerTerminalLost(
          db,
          current,
          'its terminal did not survive an Orca restart',
          (h, t) => runtime.notifyMessageArrived(h, t)
        )
      }
    }
  }
}
