import type { OrcaRuntimeService } from '../../orca-runtime'
import { listActiveHostWork } from '../db/hosts/host-load'
import { listOpenHostJobs } from '../db/hosts/host-job-store'
import {
  abandonRemoteDispatchStop,
  getRemoteDispatch,
  recordRemoteDispatchState
} from '../db/remote-owned/remote-dispatch-records'
import {
  releaseRemotePlacement,
  settleRemoteAttemptHere
} from '../db/remote-owned/remote-placements'
import { clearQueuedMove } from '../db/fleet/queued-move-store'
import { revokeGatewayTokensOfDispatch } from '../worker-accounts/worker-account-limit-switch'
import { settleHostJob } from './host-job-watch'

/**
 * The owner removes a host with its work: everything this coordinator runs there is settled here as
 * for a host that never answers again (abandoned here, jobs lost, unanswered starts released), its
 * relay tokens end, and nothing is owed to it. Returns how many were fenced.
 */
export function fenceHostWork(
  runtime: OrcaRuntimeService,
  environmentId: string,
  name: string
): number {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const work = listActiveHostWork(db, environmentId)
  const gone = `${name} was removed from the fleet`
  let fenced = 0
  for (const job of listOpenHostJobs(db)) {
    if (job.environmentId === environmentId) {
      settleHostJob(runtime, job.jobId, { state: 'lost', error: gone })
      fenced += 1
    }
  }
  const reserved = db.db
    .prepare(
      `SELECT task_id, request_key FROM remote_placements
       WHERE environment_id = ? AND state = 'reserved'`
    )
    .all(environmentId)
  for (const row of reserved) {
    if (typeof row.task_id === 'string' && typeof row.request_key === 'string') {
      releaseRemotePlacement(db, row.task_id, row.request_key)
      fenced += 1
    }
  }
  const at = new Date().toISOString()
  for (const item of work) {
    if (item.dispatchId === null || item.unconfirmed) {
      continue
    }
    try {
      const remote = getRemoteDispatch(db, item.dispatchId)
      if (remote) {
        settleRemoteAttemptHere(db, item.dispatchId, 'abandoned')
        // Settled, never deleted: runs and history read this row for how the worker ended.
        recordRemoteDispatchState(db, item.dispatchId, {
          status: remote.status,
          worker_state: 'abandoned',
          last_failure: 'abandoned',
          agent: null
        })
        abandonRemoteDispatchStop(db, item.dispatchId)
        revokeGatewayTokensOfDispatch(db, remote.conversation_id, item.dispatchId)
      } else {
        db.workerAbandonment.abandonWorkerDispatch(
          item.dispatchId,
          runtime.parts.host.getRuntimeId()
        )
      }
      runtime.parts.orchestration
        .getFederationLeases()
        .resolve(item.dispatchId, { kind: 'abandoned', at })
      clearQueuedMove(db, item.dispatchId)
      fenced += 1
    } catch (error) {
      console.warn(
        `[fleet] could not stop worker ${item.dispatchId} on ${name}:`,
        error instanceof Error ? error.message : error
      )
    }
  }
  return fenced
}
