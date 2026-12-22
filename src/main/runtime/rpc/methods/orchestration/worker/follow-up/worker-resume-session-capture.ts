import { isStructuredWorkerHandle } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  findHeldWorkerResourceForPane,
  recordWorkerResumeSession
} from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { WorkerTerminalResourceRow } from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import {
  captureDispatchProviderSession,
  captureOpenDispatchSession
} from '../../../../../orchestration/workers/transcripts/dispatch-provider-session-capture'
import { orchestrationTimestampToMs } from '../output/worker-output'

/** Save the terminal agent's conversation while its hook rows still name it: at its report, and before stop or release closes it. */
export function captureWorkerResumeSession(
  runtime: Pick<OrcaRuntimeService, 'getExactWorkerProviderSession'>,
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
    runtime.getExactWorkerProviderSession(resource.terminal_handle, attachedAtMs)
  )
}

/** The worker_done edge: its Dispatch's resource and attach time, read from the settled rows. */
export function captureReportedWorkerResumeSession(
  runtime: Pick<OrcaRuntimeService, 'getExactWorkerProviderSession'>,
  db: OrchestrationDb,
  dispatchId: string
): void {
  captureDispatchProviderSession({ runtime, db, dispatchId })
  const resource = db.getWorkerTerminalResourceByOwner(dispatchId)
  const worker = db.getWorkerDispatch(dispatchId)
  if (resource && worker) {
    captureWorkerResumeSession(runtime, db, resource, orchestrationTimestampToMs(worker.created_at))
  }
}

/** A `/clear` or resumed session in a worker's pane: keep its newest conversation as it moves. */
export function watchMovedWorkerResumeSessions(
  runtime: Pick<OrcaRuntimeService, 'getExactWorkerProviderSession'>,
  getDb: () => OrchestrationDb | null
): (sessions: readonly { paneKey: string; sessionId: string }[]) => void {
  return (sessions) => {
    const db = getDb()
    for (const { paneKey } of db ? sessions : []) {
      const owner = db && findHeldWorkerResourceForPane(db, paneKey)?.owner_dispatch_id
      if (db && owner) {
        captureReportedWorkerResumeSession(runtime, db, owner)
      } else if (db) {
        // A chat's status row sits at its conversation's pane, never at the worker's own.
        captureOpenDispatchSession({ runtime, db, paneKey })
      }
    }
  }
}
