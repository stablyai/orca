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
  type PoolDemand,
  type PoolPlan
} from '../../../../../shared/orchestration/worker-join/pool-pod-plan'
import type {
  PoolManagerStatus,
  PoolManagerSyncParams,
  PoolManagerSyncResult
} from '../../../../../shared/orchestration/worker-join/pool-manager-contract'
import { WORKER_JOIN_METHODS } from '../../../../../shared/orchestration/worker-join/worker-join-methods'
import { isWorkerFleetOn } from '../../federation/worker-fleet-switch'
import { listJoinablePools } from '../../db/hosts/joinable-pool-store'
import { membersByPod, poolManager } from './pool-pod-members'
import { noteRoomFreed } from '../../hosts/host-placement-wait'
import { freePoolPodWorkspaces } from './pool-pod-free'
import { podHostStillIdle, reopenPodHost } from './pool-pod-closing'
import {
  closeHosts,
  orphanVolumes,
  podlessMembers,
  podStates,
  retireDeletedPods,
  type ControllerRuntime
} from './pool-plan-effects'
import { forgetPodTokens, notePodTokens } from './pool-pod-tokens'
import { noteParkedPods } from './parked-pool-pods'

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
  const { byName, envByName } = membersByPod(runtime, pool.name, state.disconnectedSince, nowMs)
  // What the manager runs with, not the pool's edited settings (they apply after a helm upgrade).
  const persistence = observed.chart?.persistence ?? pool.persistentStorage === true
  const plan = await closeHosts(
    runtime,
    planPoolPods({
      settings,
      defaultSize: pool.size,
      persistence,
      pods: observed.pods,
      members: byName,
      demands: [...state.demands.values()],
      nowMs
    }),
    byName,
    envByName
  )
  const freed = await freePods(runtime, state, plan, envByName)
  const deleteVolumes = orphanVolumes(observed, byName)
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
  for (const name of plan.free) {
    reopenPodHost(envByName.get(name) ?? '')
  }
  if (!persistence) {
    await retireDeletedPods(runtime, plan, result, envByName)
  }
  noteParkedPods(pool.name, persistence ? podlessMembers(result, envByName) : [])
  state.status = {
    connected: true,
    chart: result.chart,
    pods: podStates(result, byName),
    counts: plan.status,
    lastSyncAt: new Date(nowMs).toISOString(),
    lastError: result.errors.length ? result.errors.join('; ') : null
  }
  if (plan.status.idle > 0 && state.demands.size > 0) {
    noteRoomFreed()
  }
  return changes > 0 || state.demands.size > 0 || plan.status.starting > 0
}

/** Used pods the plan keeps warm: their worker's workspaces are removed first (once, in the background). */
async function freePods(
  runtime: ControllerRuntime,
  state: PoolState,
  plan: PoolPlan,
  envByName: Map<string, string>
): Promise<string[]> {
  const done: string[] = []
  for (const name of plan.free) {
    const environmentId = envByName.get(name)
    if (!environmentId || state.freeing.has(name)) {
      continue
    }
    state.freeing.add(name)
    try {
      const db = runtime.getOrchestrationDb()
      if (
        await freePoolPodWorkspaces(runtime, environmentId, () =>
          podHostStillIdle(db, environmentId)
        )
      ) {
        done.push(name)
      }
    } catch (error) {
      console.warn(
        `[pool-manager] could not clean pod ${name}:`,
        error instanceof Error ? error.message : error
      )
    } finally {
      state.freeing.delete(name)
    }
  }
  return done
}

async function tickAll(runtime: ControllerRuntime): Promise<boolean> {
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
}
