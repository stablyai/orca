import type { OrcaRuntimeService } from '../../../orca-runtime'
import type {
  JoinablePool,
  JoinablePoolSize
} from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import {
  onDemandSettings,
  poolMode
} from '../../../../../shared/orchestration/worker-join/pool-on-demand-settings'
import {
  planPoolPods,
  type PoolDemand
} from '../../../../../shared/orchestration/worker-join/pool-pod-plan'
import type {
  PoolManagerStatus,
  PoolManagerSyncParams,
  PoolManagerSyncResult
} from '../../../../../shared/orchestration/worker-join/pool-manager-contract'
import { WORKER_JOIN_METHODS } from '../../../../../shared/orchestration/worker-join/worker-join-methods'
import { isWorkerFleetOn } from '../../federation/worker-fleet-switch'
import { listJoinablePools, noteRunningImage } from '../../db/hosts/joinable-pool-store'
import { notePodSizes } from './pool-pod-sizes'
import { membersByPod, poolManager, syncPodsSlots } from './pool-pod-members'
import { noteRoomFreed } from '../../hosts/host-placement-wait'
import { forgetUnjoinableVolumes, planVolumesToDelete, poolReuseVolumes } from './pool-volume-reuse'
import { freePlannedPods } from './pool-pod-free'
import { reopenPodHost } from './pool-pod-closing'
import { closeHosts, podStates, type ControllerRuntime } from './pool-plan-effects'
import { settleMembers } from './pool-member-pruning'
import { forgetPodTokens, notePodTokens } from './pool-pod-tokens'
import { notePoolPodChanges, poolPodChanges } from './pool-pod-changes'

export type { ControllerRuntime }

const TICK_MS = 5_000
/** Nothing waits, starts or changes: the next look comes later and later, up to this. */
const QUIET_TICK_MAX_MS = 30_000
/** A start re-asks on every placement try (at least every 15 s); one that stops asking is dropped. */
const DEMAND_TTL_MS = 45_000
const SYNC_TIMEOUT_MS = 30_000

type PoolState = {
  demands: Map<string, PoolDemand & { expiresAtMs: number }>
  status: PoolManagerStatus | null
  disconnectedSince: Map<string, number>
  /** Members without a pod and a volume, since when (pruned after a grace period). */
  podlessSince: Map<string, number>
  running: boolean
  freeing: Set<string>
}

const states = new Map<string, PoolState>()
let timer: ReturnType<typeof setTimeout> | null = null
let delayMs = TICK_MS
let controllerRuntime: ControllerRuntime | null = null

function stateOf(pool: string): PoolState {
  let state = states.get(pool)
  if (!state) {
    state = {
      demands: new Map(),
      status: null,
      disconnectedSince: new Map(),
      podlessSince: new Map(),
      running: false,
      freeing: new Set()
    }
    states.set(pool, state)
  }
  return state
}

async function sync(
  runtime: ControllerRuntime,
  managerEnv: string,
  params: PoolManagerSyncParams
): Promise<PoolManagerSyncResult> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the manager answers its own method's result shape; fields are read defensively below.
  const result = (await runtime.callOrchestrationWorkerServer(
    managerEnv,
    WORKER_JOIN_METHODS.managerSync,
    params,
    SYNC_TIMEOUT_MS
  )) as PoolManagerSyncResult
  notePodTokens(params.pool, Array.isArray(result.pods) ? result.pods : [])
  return result
}

/** Whether the pool is moving (a start waits, a pod starts, or something changed). */
async function tickPool(runtime: ControllerRuntime, pool: JoinablePool): Promise<boolean> {
  const state = stateOf(pool.name)
  const nowMs = Date.now()
  for (const [key, demand] of state.demands) {
    if (demand.expiresAtMs < nowMs) {
      state.demands.delete(key)
    }
  }
  const manager = poolManager(runtime, pool.name)
  const settings = onDemandSettings(pool)
  if (!manager) {
    state.status = {
      connected: false,
      chart: state.status?.chart ?? null,
      pods: [],
      counts: { busy: 0, idle: 0, starting: 0, max: settings.maxPods, queued: state.demands.size },
      lastSyncAt: state.status?.lastSyncAt ?? null,
      lastError: 'The pool manager has not joined yet.'
    }
    return false
  }
  const observed = await sync(runtime, manager.environmentId, {
    pool: pool.name,
    create: [],
    delete: [],
    mark: []
  })
  if (observed.chart?.image) {
    noteRunningImage(runtime.getOrchestrationDb(), pool.name, observed.chart.image)
  }
  const { byName, envByName } = membersByPod(runtime, pool.name, state.disconnectedSince, nowMs)
  // What the manager runs with, not the pool's edited settings (they apply after a helm upgrade).
  const persistence = observed.chart?.persistence ?? pool.persistentStorage === true
  const reuse = persistence && observed.chart?.volumeRetire !== 'delete'
  const demands = [...state.demands.values()]
  const volumes = poolReuseVolumes(runtime.getOrchestrationDb(), pool.name, reuse, observed, byName)
  const agentsPerPod = pool.memberMaxWorkers ?? observed.chart?.agentsPerPod ?? null
  syncPodsSlots(runtime.getOrchestrationDb(), observed.pods, envByName, agentsPerPod)
  const plan = await closeHosts(
    runtime,
    planPoolPods({
      settings,
      defaultSize: pool.size,
      persistence,
      pods: observed.pods,
      members: byName,
      demands,
      nowMs,
      agentsPerPod,
      freeVolumes: volumes.free
    }),
    byName,
    envByName
  )
  // A pod an earlier step closed whose delete or clean did not happen (a failed sync, a step that
  // threw) and that this plan keeps takes work again; a deleted pod is no longer observed.
  const going = new Set([...plan.delete.map((d) => d.name), ...plan.free])
  for (const pod of observed.pods) {
    if (!going.has(pod.name)) {
      reopenPodHost(envByName.get(pod.name) ?? '')
    }
  }
  const freed = await freePlannedPods(runtime, state.freeing, plan.free, envByName)
  const deleteVolumes = planVolumesToDelete(pool.name, volumes.removed, {
    result: observed,
    members: byName,
    plan,
    demands
  })
  const changes =
    plan.create.length +
    plan.delete.length +
    plan.markUsed.length +
    freed.length +
    deleteVolumes.length
  const result = changes
    ? await sync(runtime, manager.environmentId, {
        pool: pool.name,
        create: plan.create,
        delete: plan.delete.map((d) => d.name),
        mark: [
          ...plan.markUsed.map((name) => ({ name, used: true })),
          ...freed.map((name) => ({ name, used: false }))
        ],
        deleteVolumes
      })
    : observed
  if (deleteVolumes.length > 0) {
    console.info(
      `[pool-manager] pool ${pool.name}: deleting free claims ${deleteVolumes.join(', ')}`
    )
  }
  if (changes) {
    notePoolPodChanges(poolPodChanges(pool.name, observed.pods, result.pods, plan, envByName))
  }
  for (const name of plan.free) {
    reopenPodHost(envByName.get(name) ?? '')
  }
  await settleMembers(runtime, pool.name, {
    reuse,
    plan,
    result,
    members: byName,
    envByName,
    podlessSince: state.podlessSince,
    nowMs
  })
  state.status = {
    connected: true,
    chart: result.chart,
    pods: podStates(result, byName, agentsPerPod),
    counts: plan.status,
    lastSyncAt: new Date(nowMs).toISOString(),
    lastError: result.errors.length ? result.errors.join('; ') : null
  }
  const sizesChanged = notePodSizes(runtime.getOrchestrationDb(), pool, result.pods)
  if ((plan.status.idle > 0 || sizesChanged) && state.demands.size > 0) {
    noteRoomFreed()
  }
  return changes > 0 || state.demands.size > 0 || plan.status.starting > 0
}

/** Hosts whose joined member is gone are looked for at most this often (first: the first tick). */
const ORPHAN_SWEEP_MS = 60_000
let lastOrphanSweepMs = 0

async function sweepOrphanedHosts(runtime: ControllerRuntime): Promise<void> {
  const nowMs = Date.now()
  if (nowMs - lastOrphanSweepMs < ORPHAN_SWEEP_MS) {
    return
  }
  lastOrphanSweepMs = nowMs
  const { retireOrphanedJoinedHosts } = await import('../../hosts/orphaned-joined-hosts')
  await retireOrphanedJoinedHosts(runtime).catch((error: unknown) =>
    console.warn(
      '[pool-manager] could not retire hosts whose member is gone:',
      error instanceof Error ? error.message : error
    )
  )
}

async function tickAll(runtime: ControllerRuntime): Promise<boolean> {
  await sweepOrphanedHosts(runtime)
  let moving = false
  for (const pool of listJoinablePools(runtime.getOrchestrationDb())) {
    if (poolMode(pool) !== 'on-demand') {
      continue
    }
    const state = stateOf(pool.name)
    if (state.running) {
      continue
    }
    state.running = true
    try {
      moving = (await tickPool(runtime, pool)) || moving
    } catch (error) {
      state.status = {
        ...(state.status ?? {
          connected: false,
          chart: null,
          pods: [],
          counts: { busy: 0, idle: 0, starting: 0, max: onDemandSettings(pool).maxPods, queued: 0 }
        }),
        lastSyncAt: state.status?.lastSyncAt ?? null,
        lastError: error instanceof Error ? error.message : String(error)
      }
    } finally {
      state.running = false
    }
  }
  return moving
}

function schedule(runtime: OrcaRuntimeService): void {
  timer = setTimeout(() => {
    const step = isWorkerFleetOn(runtime) ? tickAll(runtime) : Promise.resolve(false)
    void step.then((moving) => {
      delayMs = moving ? TICK_MS : Math.min(delayMs * 2, QUIET_TICK_MAX_MS)
      schedule(runtime)
    })
  }, delayMs)
  timer.unref?.()
}

/** Starts the reconcile loop of every on-demand pool (coordinator side; idle while the fleet is off). */
export function startOnDemandPools(runtime: OrcaRuntimeService): void {
  controllerRuntime = runtime
  if (timer) {
    return
  }
  schedule(runtime)
}

/** A new start: look now, and keep looking often while it waits. */
function kick(): void {
  delayMs = TICK_MS
  if (controllerRuntime) {
    void tickAll(controllerRuntime)
  }
}

/** A start waits for a pod of this size in the pool; asked again on each placement try. */
export function requestPoolPod(
  pool: string,
  key: string,
  size: JoinablePoolSize,
  volume: string | null = null
): { queued: boolean } {
  const state = stateOf(pool)
  const nowMs = Date.now()
  const known = state.demands.get(key)
  state.demands.set(key, {
    key,
    size,
    volume,
    sinceMs: known?.sinceMs ?? nowMs,
    expiresAtMs: nowMs + DEMAND_TTL_MS
  })
  if (!known) {
    kick()
  }
  return { queued: (state.status?.counts.queued ?? 0) > 0 }
}

/** The start got its host: its demand is met, whichever pool it waited on. */
export function settlePoolDemand(key: string): void {
  for (const state of states.values()) {
    state.demands.delete(key)
  }
}

export function poolManagerStatus(pool: string): PoolManagerStatus | null {
  return states.get(pool)?.status ?? null
}

/** Forgets a deleted pool's state. */
export function forgetPoolController(pool: string): void {
  states.delete(pool)
  forgetPodTokens(pool)
  forgetUnjoinableVolumes(pool)
}
