// Electron-free: runs on the orchestration reader thread (or in place for in-memory test DBs).
import type { OrchestrationDbConnection } from '../orchestration-db'
import { listWorkerReportWaitCandidates } from './worker-report-wait-candidates'
import { listWorkerTerminalResources } from './worker-terminal-listing'
import type { WorkerTerminalListRow } from './worker-terminal-list-page-read'

/** The worker-list rows an empty Run check projects to decide whether to wait for worker reports,
 *  one array per projection slice. */
export function readWorkerReportWaitRows(
  connection: OrchestrationDbConnection,
  runId: string
): WorkerTerminalListRow[][] {
  return listWorkerReportWaitCandidates
    .call(connection, runId)
    .map((dispatchIds) => listWorkerTerminalResources.call(connection, { runId, dispatchIds }))
}
