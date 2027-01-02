import type { OrcaRuntimeService } from '../../../orca-runtime'
import type {
  ObservedPoolPod,
  PoolPodMember
} from '#shared/orchestration/worker-join/pool-pod-plan'
import { podSlots } from '#shared/orchestration/worker-join/pool-on-demand-settings'
import { listActiveHostWork } from '../../db/hosts/host-load'
import { setHostMaxWorkers } from '../../db/hosts/host-registry-store'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { activePoolMembers, type StoredJoinedWorker } from '../joined-worker-store'
import { coordinatorWorkerTunnels } from '../coordinator-worker-tunnels-instance'
import { isPoolManagerHost } from './pool-manager-hosts'

type MembersRuntime = {
  parts: { orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'> }
}

export function isConnected(worker: StoredJoinedWorker): boolean {
  return coordinatorWorkerTunnels()?.isConnected(worker.tunnelId) ?? false
}

/** The connected manager of the pool, if it joined. */
export function poolManager(runtime: MembersRuntime, pool: string): StoredJoinedWorker | null {
  const db = runtime.parts.orchestration.getOrchestrationDb()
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

/** When the host's latest worker finished and stayed open (its latest Dispatch succeeded); null otherwise. */
function keptOpenSinceMs(runtime: MembersRuntime, environmentId: string): number | null {
  const row = runtime.parts.orchestration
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
  const db = runtime.parts.orchestration.getOrchestrationDb()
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
    const agents = listActiveHostWork(db, worker.environmentId).length
    byName.set(worker.name, {
      connected,
      disconnectedSinceMs: disconnectedSince.get(worker.environmentId) ?? null,
      busy: agents > 0,
      agents,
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

/** Each joined pod's agent limit follows the pool's agents per pod for its size; with Auto it has
 *  none, and its own size (limits and the requests of its agents) decides by resource fit. */
export function syncPodsSlots(
  db: OrchestrationDb,
  pods: readonly ObservedPoolPod[],
  envByName: Map<string, string>,
  agentsPerPod: number | null
): void {
  for (const pod of pods) {
    const environmentId = envByName.get(pod.name)
    if (environmentId) {
      setHostMaxWorkers(
        db,
        environmentId,
        agentsPerPod === null ? null : podSlots(pod.size, agentsPerPod)
      )
    }
  }
}
