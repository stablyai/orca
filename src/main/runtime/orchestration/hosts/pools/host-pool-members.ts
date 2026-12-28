import { errorMessage } from '#shared/errors/error-message'
import { randomUUID } from 'node:crypto'
import {
  deletePoolMember,
  getPoolMember,
  insertPoolMember,
  listPoolMembers,
  moveMember,
  type StoredPoolMember
} from '../../db/hosts/host-pool-store'
import {
  getStoredHost,
  setHostMaxWorkers,
  writeHostSettings
} from '../../db/hosts/host-registry-store'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { HostPool } from '#shared/orchestration/hosts/host-pool-contract'
import type { WorkWeight } from '#shared/orchestration/hosts/host-registry-contract'
import {
  hostPoolRecipes,
  PoolCapacityError,
  type HostPoolRecipePort,
  type PoolRuntime
} from './host-pool-recipe-port'
import { ensureHostLeases } from '../host-liveness-hooks'
import { noteRoomFreed } from '../host-placement-wait'
import { retireFleetHost } from '../fleet-host-retirement'

function errorText(error: unknown): string {
  return errorMessage(error)
}

function recipes(): HostPoolRecipePort {
  const port = hostPoolRecipes()
  if (!port) {
    throw new Error(
      'This Orca cannot run pool recipes (no desktop or headless host installed them).'
    )
  }
  return port
}

/**
 * The pool as one size class runs it: that class's own pinned recipe. Members made before pools
 * had sizes (or of a size since removed) keep the pool's recipe.
 */
export function poolForClass(pool: HostPool, sizeClass: WorkWeight | null | undefined): HostPool {
  const size = sizeClass ? pool.sizes?.[sizeClass] : undefined
  return size
    ? { ...pool, recipeId: size.recipeId, recipeFingerprint: size.recipeFingerprint }
    : pool
}

/** A light member takes light work only; a heavy one whatever the pool takes. */
function memberAccepts(pool: HostPool, sizeClass: WorkWeight | null | undefined): WorkWeight[] {
  return sizeClass === 'light' ? ['light'] : pool.accepts
}

/** Every member's worker limit follows the pool's (an edit applies without remaking them); with
 *  `from`, only members that still hold that limit. */
export function syncPoolMemberLimits(db: OrchestrationDb, pool: HostPool, from?: number): void {
  for (const member of listPoolMembers(db, pool.name)) {
    if (
      member.environmentId &&
      (from === undefined || getStoredHost(db, member.environmentId)?.maxWorkers === from)
    ) {
      setHostMaxWorkers(db, member.environmentId, pool.memberMaxWorkers)
    }
  }
}

/** A new member joins the registry as the pool says: its labels plus pool=<name>, no trust. */
async function registerMember(
  runtime: PoolRuntime,
  pool: HostPool,
  environmentId: string,
  sizeClass: WorkWeight | null | undefined
) {
  const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(environmentId)
  writeHostSettings(
    runtime.parts.orchestration.getOrchestrationDb(),
    environmentId,
    {
      hostClass: 'ephemeral',
      accepts: memberAccepts(pool, sizeClass),
      trust: pool.trust,
      labels: { ...pool.labels, pool: pool.name },
      maxWorkers: pool.memberMaxWorkers
    },
    server.peerFingerprint
  )
}

/** Runs create for a member row in `creating` (again after a restart: create is keyed by the
 *  instance ID, so the recipe returns the same server). */
export async function finishCreate(
  runtime: PoolRuntime,
  pool: HostPool,
  member: StoredPoolMember
): Promise<string> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  try {
    const made = await recipes().create(poolForClass(pool, member.sizeClass), member.instanceId)
    if (!moveMember(db, member.instanceId, ['creating'], 'ready', made)) {
      // Removed while it was being made: nothing may use it, so it goes again at once.
      await recipes()
        .destroy(
          poolForClass(pool, member.sizeClass),
          member.instanceId,
          made.environmentId,
          made.recipeResult
        )
        .catch((error) =>
          console.warn('[orchestration] Orphaned pool member cleanup failed:', error)
        )
      throw new Error(
        `Pool ${pool.name}: member ${member.instanceId} was removed while it was made.`
      )
    }
    await registerMember(runtime, pool, made.environmentId, member.sizeClass)
    ensureHostLeases(runtime)
    return made.environmentId
  } catch (error) {
    if (error instanceof PoolCapacityError || recipes().isCapacityError(error)) {
      // Nothing was made: the place stays free for the next try.
      deletePoolMember(db, member.instanceId)
    } else {
      moveMember(db, member.instanceId, ['creating'], 'failed', { error: errorText(error) })
    }
    throw error
  }
}

export async function createMember(
  runtime: PoolRuntime,
  pool: HostPool,
  sizeClass: WorkWeight | null = null
): Promise<string> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const instanceId = `${pool.name}-${randomUUID().replaceAll('-', '').slice(0, 8)}`
  insertPoolMember(db, pool.name, instanceId, sizeClass)
  return finishCreate(runtime, pool, getPoolMember(db, instanceId)!)
}

const resuming = new Map<string, Promise<string | null>>()

/** The resume of this member already under way here, to wait on instead of starting another. */
export function resumeInFlight(instanceId: string): Promise<string | null> | undefined {
  return resuming.get(instanceId)
}

/** Resumes a suspended member; null when another step took it first. */
export function resumeMember(
  runtime: PoolRuntime,
  pool: HostPool,
  member: StoredPoolMember,
  alreadyResuming = false
): Promise<string | null> {
  const running = resuming.get(member.instanceId)
  if (running) {
    return running
  }
  const step = runResume(runtime, pool, member, alreadyResuming).finally(() =>
    resuming.delete(member.instanceId)
  )
  resuming.set(member.instanceId, step)
  return step
}

async function runResume(
  runtime: PoolRuntime,
  pool: HostPool,
  member: StoredPoolMember,
  alreadyResuming = false
): Promise<string | null> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  if (!member.environmentId) {
    return null
  }
  if (!alreadyResuming && !moveMember(db, member.instanceId, ['suspended'], 'resuming')) {
    return null
  }
  try {
    const recipeResult = await recipes().resume(
      poolForClass(pool, member.sizeClass),
      member.instanceId,
      member.environmentId,
      member.recipeResult
    )
    moveMember(db, member.instanceId, ['resuming'], 'ready', { recipeResult })
    ensureHostLeases(runtime)
    return member.environmentId
  } catch (error) {
    const capacity = recipes().isCapacityError(error)
    moveMember(db, member.instanceId, ['resuming'], capacity ? 'suspended' : 'failed', {
      error: errorText(error)
    })
    throw error
  }
}

export async function suspendMember(
  runtime: PoolRuntime,
  pool: HostPool,
  member: StoredPoolMember,
  alreadySuspending = false
): Promise<void> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  if (!alreadySuspending && !moveMember(db, member.instanceId, ['ready'], 'suspending')) {
    return
  }
  try {
    await recipes().suspend(
      poolForClass(pool, member.sizeClass),
      member.instanceId,
      member.recipeResult
    )
    moveMember(db, member.instanceId, ['suspending'], 'suspended')
    noteRoomFreed()
  } catch (error) {
    // Still running: it stays a member with room, and the next idle pass tries again.
    moveMember(db, member.instanceId, ['suspending'], 'ready', { error: errorText(error) })
  }
}

export async function destroyMember(
  runtime: PoolRuntime,
  pool: HostPool,
  member: StoredPoolMember
): Promise<void> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  if (!moveMember(db, member.instanceId, [member.state], 'destroying')) {
    throw new Error(
      `Pool ${pool.name}: member ${member.instanceId} changed state while it was being removed; try again.`
    )
  }
  try {
    await recipes().destroy(
      poolForClass(pool, member.sizeClass),
      member.instanceId,
      member.environmentId,
      member.recipeResult
    )
    if (member.environmentId) {
      // Members are destroyed only with their pool; their host record goes with them.
      // Not deferred: recipe members are paired directly (no tunnel the sweep could find), and
      // a pool is removed, or its destroy resumed, only once none of its members runs work.
      await retireFleetHost(runtime, member.environmentId, {
        reason: 'pool-removed',
        revokeInstallation: false
      }).catch(() => undefined)
    }
    deletePoolMember(db, member.instanceId)
    noteRoomFreed()
  } catch (error) {
    moveMember(db, member.instanceId, ['destroying'], 'failed', { error: errorText(error) })
    throw error
  }
}

/** Members a pool counts against its maximum: every one that is not failed. */
export function activeMembers(runtime: PoolRuntime, pool: HostPool): StoredPoolMember[] {
  return listPoolMembers(runtime.parts.orchestration.getOrchestrationDb(), pool.name).filter(
    (member) => member.state !== 'failed'
  )
}
