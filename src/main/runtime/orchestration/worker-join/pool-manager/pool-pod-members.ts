import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { PoolPodMember } from '../../../../../shared/orchestration/worker-join/pool-pod-plan'
import { listActiveHostWork } from '../../db/hosts/host-load'
import { activePoolMembers, type StoredJoinedWorker } from '../joined-worker-store'
import { coordinatorWorkerTunnels } from '../coordinator-worker-tunnels-instance'
import { isPoolManagerHost } from './pool-manager-hosts'

type MembersRuntime = Pick<OrcaRuntimeService, 'getOrchestrationDb'>

export function isConnected(worker: StoredJoinedWorker): boolean {
  return coordinatorWorkerTunnels()?.isConnected(worker.tunnelId) ?? false
}

/** The connected manager of the pool, if it joined. */
export function poolManager(runtime: MembersRuntime, pool: string): StoredJoinedWorker | null {
  const db = runtime.getOrchestrationDb()
  return (
    activePoolMembers(db, pool).find(
      (w) => isPoolManagerHost(db, w.environmentId) && isConnected(w)
    ) ?? null
  )
}

function parseSqlTime(value: unknown): number | null {
  if (typeof value !== 'string' || !value) {
    return null
  }
  const ms = Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`)
  return Number.isFinite(ms) ? ms : null
}

/** When the host's last worker finished and stayed open (its latest Dispatch succeeded); null otherwise. */
function keptOpenSinceMs(runtime: MembersRuntime, environmentId: string): number | null {
  const row = runtime
    .getOrchestrationDb()
    .db.prepare(
      `SELECT worker_state AS s, updated_at AS u, progress_updated_at AS p FROM remote_dispatches
       WHERE environment_id = ? ORDER BY updated_at DESC LIMIT 1`
    )
    .get(environmentId)
  if (row?.s !== 'succeeded') {
    return null
  }
  const times = [parseSqlTime(row.u), parseSqlTime(row.p)].filter((t): t is number => t !== null)
  return times.length ? Math.max(...times) : null
}

/** The pool's pod members by pod name; `disconnectedSince` keeps when each was first seen gone. */
export function membersByPod(
  runtime: MembersRuntime,
  pool: string,
  disconnectedSince: Map<string, number>,
  nowMs: number
) {
  const db = runtime.getOrchestrationDb()
  const byName = new Map<string, PoolPodMember>()
  const envByName = new Map<string, string>()
  for (const worker of activePoolMembers(db, pool)) {
    if (isPoolManagerHost(db, worker.environmentId)) {
      continue
    }
    const connected = isConnected(worker)
    if (connected) {
      disconnectedSince.delete(worker.environmentId)
    } else if (!disconnectedSince.has(worker.environmentId)) {
      disconnectedSince.set(worker.environmentId, nowMs)
    }
    byName.set(worker.name, {
      connected,
      disconnectedSinceMs: disconnectedSince.get(worker.environmentId) ?? null,
      busy: listActiveHostWork(db, worker.environmentId).length > 0,
      keptOpenSinceMs: keptOpenSinceMs(runtime, worker.environmentId)
    })
    envByName.set(worker.name, worker.environmentId)
  }
  const known = new Set(envByName.values())
  for (const environmentId of disconnectedSince.keys()) {
    if (!known.has(environmentId)) {
      disconnectedSince.delete(environmentId)
    }
  }
  return { byName, envByName }
}
