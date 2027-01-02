import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { HostSelector } from '#shared/orchestration/hosts/host-selector'
import type { WorkWeight } from '#shared/orchestration/hosts/host-registry-contract'
import { workNeeds, type WorkNeeds } from '#shared/orchestration/hosts/host-resources-contract'
import type { PoolSize } from '#shared/orchestration/hosts/host-pool-limits'
import type { PlanPool } from '#shared/orchestration/hosts/spread-planner'
import type {
  JoinablePool,
  JoinablePoolSize
} from '#shared/orchestration/worker-join/worker-join-contract'
import {
  onDemandSettings,
  effectiveMaxSize,
  largerPodSize,
  podSizeCovers,
  podSizeForWork,
  podSlots,
  poolMode,
  POD_OVERHEAD_MIB,
  type StartSizeSource
} from '#shared/orchestration/worker-join/pool-on-demand-settings'
import { getJoinablePool, listJoinablePools } from '../../db/hosts/joinable-pool-store'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { listJoinedWorkers } from '../joined-worker-store'
import { poolManagerStatus, requestPoolPod } from './on-demand-pool-controller'
import { poolAgentsPerPod } from './pool-pod-slots'

/** How long a start on an on-demand pool waits for its pod when it named no --queue-ms. */
export const ON_DEMAND_DEFAULT_WAIT_MS = 10 * 60_000

/** The on-demand joinable pool a `pool=<name>` selector names, if any. */
export function selectorOnDemandPool(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  },
  selector: HostSelector
): JoinablePool | null {
  if (selector.kind !== 'match') {
    return null
  }
  const term = selector.conditions.find((condition) => condition.kind === 'pool')
  const pool = term
    ? getJoinablePool(runtime.parts.orchestration.getOrchestrationDb(), term.value)
    : null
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
  const size = podSizeForWork(weight, needs, source, pool.size, settings)
  if (needs.ramMib + POD_OVERHEAD_MIB > size.memoryMib) {
    return {
      ok: false,
      reason: `Pool ${pool.name} makes pods of at most ${formatPodSize(size)}; this work needs more.`
    }
  }
  const { queued } = requestPoolPod(pool.name, key, size)
  const pod = `${weight === 'heavy' && settings.heavySize ? 'heavy ' : ''}${formatPodSize(size)} pod`
  return {
    ok: true,
    message: queued
      ? `Pool ${pool.name} is at its limit (${settings.maxPods} pods); this start is queued for a ${pod}.`
      : `Pool ${pool.name} is starting a ${pod} for this work.`
  }
}

/**
 * On-demand pools as a spread plan may grow them: each new pod is a member of the size a start of
 * that weight gets, within the pool's max pods and its CPU and memory totals.
 */
export function onDemandPlanPools(runtime: {
  parts: { orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'> }
}): PlanPool[] {
  return listJoinablePools(runtime.parts.orchestration.getOrchestrationDb())
    .filter((pool) => poolMode(pool) === 'on-demand')
    .map((pool) => {
      const settings = onDemandSettings(pool)
      const status = poolManagerStatus(pool.name)
      const pods = (status?.pods ?? []).filter((pod) => pod.state !== 'failed')
      const left = (cap: number | null, pick: (size: JoinablePoolSize) => number) =>
        cap === null ? null : pods.reduce((room, pod) => room - pick(pod.size), cap)
      const sizes: Partial<Record<WorkWeight, PoolSize>> = Object.fromEntries(
        pool.accepts.map((weight) => {
          const size = podSizeForWork(weight, workNeeds({ weight }), {}, pool.size, settings)
          return [weight, { recipeId: '', recipeFingerprint: '', ...size }]
        })
      )
      return {
        name: pool.name,
        trust: pool.trust,
        accepts: pool.accepts,
        labels: pool.labels,
        sizes,
        maxMembers: settings.maxPods,
        memberMaxWorkers: podSlots(pool.size, poolAgentsPerPod(pool)),
        members: [],
        activeMembers: pods.length,
        suspended: {},
        headroom: {
          cpu: left(settings.totalCpu, (size) => size.cpu),
          memoryMib: left(settings.totalMemoryMib, (size) => size.memoryMib),
          ephemeralMib: null,
          pods: null,
          volumes: null
        },
        ...(status?.connected
          ? {}
          : { growthBlocked: `pool ${pool.name}: its manager is not connected` })
      }
    })
}

/** Pod hosts of pools with a heavy size: whether the pod (reported, else recorded) is that large. */
export function heavyPodHosts(db: OrchestrationDb): Map<string, boolean | 'unknown'> {
  const pools = new Map(
    listJoinablePools(db).flatMap((pool) => {
      const heavy = poolMode(pool) === 'on-demand' ? onDemandSettings(pool).heavySize : null
      return heavy ? [[pool.name, { pool, heavy }] as const] : []
    })
  )
  const hosts = new Map<string, boolean | 'unknown'>()
  if (pools.size === 0) {
    return hosts
  }
  for (const worker of listJoinedWorkers(db)) {
    const entry = worker.state === 'joined' && worker.pool ? pools.get(worker.pool) : undefined
    if (!entry) {
      continue
    }
    const reported = poolManagerStatus(entry.pool.name)?.pods.find((p) => p.name === worker.name)
    const size = reported?.size ?? entry.pool.podSizes?.[worker.name]
    hosts.set(worker.environmentId, size ? podSizeCovers(size, entry.heavy) : 'unknown')
  }
  return hosts
}

/** Back at the size it had (a heavy pod stays heavy), never below the default nor above the caps. */
function wakePodSize(pool: JoinablePool, had: JoinablePoolSize | undefined): JoinablePoolSize {
  if (!had) {
    return pool.size
  }
  const settings = onDemandSettings(pool)
  const max = effectiveMaxSize(settings)
  const size = largerPodSize(had, pool.size)
  const cap = (value: number, ...caps: (number | null | undefined)[]) =>
    Math.min(value, ...caps.flatMap((c) => (c ? [c] : [])))
  return {
    cpu: cap(size.cpu, max?.cpu, settings.totalCpu),
    memoryMib: cap(size.memoryMib, max?.memoryMib, settings.totalMemoryMib),
    ephemeralMib: cap(size.ephemeralMib, max?.ephemeralMib)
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
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  },
  environmentId: string,
  isConnected: (tunnelId: string) => boolean
): Promise<void> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const { getJoinedWorker } = await import('../joined-worker-store')
  const worker = getJoinedWorker(db, environmentId)
  const pool = worker?.pool ? getJoinablePool(db, worker.pool) : null
  if (!worker || worker.state !== 'joined' || !pool || poolMode(pool) !== 'on-demand') {
    return
  }
  const { settlePoolDemand, poolManagerStatus } = await import('./on-demand-pool-controller')
  // Volumes exist only when the running chart keeps them, whatever the pool's edited settings say.
  const chart = poolManagerStatus(pool.name)?.chart
  const persistence = chart?.persistence ?? pool.persistentStorage === true
  if (!persistence || chart?.volumeRetire === 'delete' || isConnected(worker.tunnelId)) {
    return
  }
  const wakeSize = wakePodSize(pool, pool.podSizes?.[worker.name])
  const key = `wake:${environmentId}`
  const deadline = Date.now() + WAKE_TIMEOUT_MS
  try {
    while (Date.now() < deadline && !isConnected(worker.tunnelId)) {
      requestPoolPod(pool.name, key, wakeSize, worker.name)
      await new Promise((resolve) => setTimeout(resolve, WAKE_POLL_MS))
    }
  } finally {
    settlePoolDemand(key)
  }
}
