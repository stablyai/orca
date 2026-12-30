import { isStructuredWorkerHandle } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  findHeldWorkerResourceForPane,
  recordWorkerResumeSession
} from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { WorkerTerminalResourceRow } from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import type { AgentWorkersPart } from '../../../../../orchestration/workers/agent-workers-part'
import { orchestrationTimestampToMs } from '../output/worker-output'
import { nameCodexWorkerThread } from '../codex-worker-thread'

/** Save the terminal agent's conversation while its hook rows still name it: at its report, and before stop or release closes it. */
export function captureWorkerResumeSession(
  workers: Pick<AgentWorkersPart, 'getExactWorkerProviderSession'>,
  db: OrchestrationDb,
  resource: Pick<WorkerTerminalResourceRow, 'id' | 'terminal_handle'>,
  attachedAtMs: number
): void {
  if (isStructuredWorkerHandle(resource.terminal_handle)) {
    return
  }
  recordWorkerResumeSession(
    db,
    resource.id,
    workers.getExactWorkerProviderSession(resource.terminal_handle, attachedAtMs)
  )
}

/** The worker_done edge: its Dispatch's resource and attach time, read from the settled rows. */
export function captureReportedWorkerResumeSession(
  workers: Pick<AgentWorkersPart, 'getExactWorkerProviderSession'>,
  db: OrchestrationDb,
  dispatchId: string
): void {
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  if (resource && worker) {
    captureWorkerResumeSession(workers, db, resource, orchestrationTimestampToMs(worker.created_at))
  }
}

/** A new turn, `/clear` or resumed session in a worker's pane: keep its newest conversation. */
export function watchMovedWorkerResumeSessions(
  workers: Pick<AgentWorkersPart, 'getExactWorkerProviderSession'>,
  getDb: () => OrchestrationDb | null
): (panes: readonly { paneKey: string }[]) => void {
  return (panes) => {
    const db = getDb()
    for (const { paneKey } of db ? panes : []) {
      const owner = db && findHeldWorkerResourceForPane(db, paneKey)?.owner_dispatch_id
      if (db && owner) {
        captureReportedWorkerResumeSession(workers, db, owner)
        nameCodexWorkerThread(db, owner)
      }
    }
  }
}
