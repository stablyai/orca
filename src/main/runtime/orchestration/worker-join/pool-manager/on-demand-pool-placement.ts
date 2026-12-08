import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { HostSelector } from '../../../../../shared/orchestration/hosts/host-selector'
import type { WorkWeight } from '../../../../../shared/orchestration/hosts/host-registry-contract'
import type { WorkNeeds } from '../../../../../shared/orchestration/hosts/host-resources-contract'
import type {
  JoinablePool,
  JoinablePoolSize
} from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import {
  onDemandSettings,
  podSizeForStart,
  poolMode,
  POD_OVERHEAD_MIB,
  type StartSizeSource
} from '../../../../../shared/orchestration/worker-join/pool-on-demand-settings'
import { getJoinablePool } from '../../db/hosts/joinable-pool-store'
import { requestPoolPod } from './on-demand-pool-controller'

/** How long a start on an on-demand pool waits for its pod when it named no --queue-ms. */
export const ON_DEMAND_DEFAULT_WAIT_MS = 10 * 60_000

/** The on-demand joinable pool a `pool=<name>` selector names, if any. */
export function selectorOnDemandPool(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'>,
  selector: HostSelector
): JoinablePool | null {
  if (selector.kind !== 'match') {
    return null
  }
  const term = selector.conditions.find((condition) => condition.kind === 'pool')
  const pool = term ? getJoinablePool(runtime.getOrchestrationDb(), term.value) : null
  return pool && poolMode(pool) === 'on-demand' ? pool : null
}

export function formatPodSize(size: JoinablePoolSize): string {
  const gib = (mib: number) => `${Math.round((mib / 1024) * 10) / 10} GiB`
  return `${size.cpu} CPU / ${gib(size.memoryMib)}${size.ephemeralMib ? ` / ${gib(size.ephemeralMib)} disk` : ''}`
}

export type OnDemandAsk = { ok: true; message: string } | { ok: false; reason: string }

/**
 * No live pod of the pool fits this start: asks the pool's manager for one of the start's size.
 * The start then waits (as for a full pool) and takes the pod once it joined.
 */
export function askOnDemandPod(
  pool: JoinablePool,
  weight: WorkWeight,
  needs: WorkNeeds,
  source: StartSizeSource,
  key: string
): OnDemandAsk {
  if (!pool.accepts.includes(weight)) {
    return { ok: false, reason: `Pool ${pool.name} does not take ${weight} work.` }
  }
  const settings = onDemandSettings(pool)
  const size = podSizeForStart(needs, source, pool.size, settings.maxSize)
  if (needs.ramMib + POD_OVERHEAD_MIB > size.memoryMib) {
    return {
      ok: false,
      reason: `Pool ${pool.name} makes pods of at most ${formatPodSize(size)}; this work needs more.`
    }
  }
  const { queued } = requestPoolPod(pool.name, key, size)
  return {
    ok: true,
    message: queued
      ? `Pool ${pool.name} is at its limit (${settings.maxPods} pods); this start is queued for a ${formatPodSize(size)} pod.`
      : `Pool ${pool.name} is starting a ${formatPodSize(size)} pod for this work.`
  }
}

const WAKE_TIMEOUT_MS = 5 * 60_000
const WAKE_POLL_MS = 2_000

/**
 * A command or message for a worker whose on-demand pod went (idle timeout) starts a pod on that
 * host's persistent volume; the same Orca comes back on it and resumes its tunnel. Waits for it
 * up to 5 min; a host on temporary disk cannot come back and is left as it is.
 */
export async function wakeOnDemandMember(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'>,
  environmentId: string,
  isConnected: (tunnelId: string) => boolean
): Promise<void> {
  const db = runtime.getOrchestrationDb()
  const { getJoinedWorker } = await import('../joined-worker-store')
  const worker = getJoinedWorker(db, environmentId)
  const pool = worker?.pool ? getJoinablePool(db, worker.pool) : null
  if (!worker || worker.state !== 'joined' || !pool || poolMode(pool) !== 'on-demand') {
    return
  }
  const { settlePoolDemand, poolManagerStatus } = await import('./on-demand-pool-controller')
  // Volumes exist only when the running chart keeps them, whatever the pool's edited settings say.
  const persistence =
    poolManagerStatus(pool.name)?.chart?.persistence ?? pool.persistentStorage === true
  if (!persistence || isConnected(worker.tunnelId)) {
    return
  }
  const key = `wake:${environmentId}`
  const deadline = Date.now() + WAKE_TIMEOUT_MS
  try {
    while (Date.now() < deadline && !isConnected(worker.tunnelId)) {
      requestPoolPod(pool.name, key, pool.size, worker.name)
      await new Promise((resolve) => setTimeout(resolve, WAKE_POLL_MS))
    }
  } finally {
    settlePoolDemand(key)
  }
}
