import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../../rpc/core'
import { OrchestrationError } from '../../orchestration-error'
import {
  deleteHostPool,
  getHostPool,
  listHostPools,
  listPoolMembers,
  writeHostPool
} from '../../db/hosts/host-pool-store'
import type {
  HostPool,
  HostPoolListResult
} from '../../../../../shared/orchestration/hosts/host-pool-contract'
import type {
  PoolRemoveParams,
  PoolSetParams
} from '../../../../../shared/rpc-contract/orchestration/orchestration-host-pool-params'
import { destroyMember, syncPoolMemberLimits } from './host-pool-members'
import { isPersonCaller } from '../../../rpc/methods/orchestration/access/worker-approval-access'
import { hostPoolRecipes, type HostPoolRecipePort } from './host-pool-recipe-port'
import { WORK_WEIGHTS } from '../../../../../shared/orchestration/hosts/host-registry-contract'
import type { PoolBudget } from '../../../../../shared/orchestration/hosts/host-pool-limits'
import { POOL_HEADROOM_LIST_MAX_AGE_MS, readPoolHeadroom } from './host-pool-growth'
import { serializedPlacement } from '../host-placement-holds'
import { waitingStarts } from '../host-placement-wait'
import { countHostLoads } from '../../db/hosts/host-load'
import { armPoolSweep } from './host-pool-sweep'

type SetParams = ReturnType<typeof PoolSetParams.parse>
type RemoveParams = ReturnType<typeof PoolRemoveParams.parse>

/** Whether a member's finished work is all archived here (move/resume's store); why not, or null.
 *  Installed by move/resume; without it only unsettled work blocks a destroy. */
type ArchiveCheck = (environmentId: string) => Promise<string | null>

let archiveCheck: ArchiveCheck | null = null

export function installMemberArchiveCheck(check: ArchiveCheck | null): void {
  archiveCheck = check
}

async function memberWorkNotSaved(environmentId: string): Promise<string | null> {
  return archiveCheck ? archiveCheck(environmentId) : null
}

type OwnerContext = Pick<
  RpcContext,
  'caller' | 'orchestrationCaller' | 'clientKind' | 'clientCapabilities'
>

/** Declaring or removing a pool runs a repository's scripts and makes or deletes servers: never
 *  an agent session's or a paired Orca's act. */
function refuseNonOwner(ctx: OwnerContext): void {
  if (ctx.orchestrationCaller) {
    throw new OrchestrationError(
      'forbidden',
      'Pools are declared and removed by you outside an agent session. No effects were applied.',
      { effectsApplied: false }
    )
  }
}

type PoolSizes = NonNullable<HostPool['sizes']>

/** The sizes after this change, each size's recipe read and pinned now like the pool's own. */
async function pinnedSizes(
  port: HostPoolRecipePort,
  params: SetParams,
  current: HostPool | null,
  repoPath: string
): Promise<{ sizes?: PoolSizes }> {
  const merged: PoolSizes = { ...current?.sizes }
  for (const weight of WORK_WEIGHTS) {
    const change = params.sizes?.[weight]
    if (change === null) {
      delete merged[weight]
    } else if (change) {
      const recipeFingerprint = await port.recipeFingerprint({
        name: params.pool,
        repoPath,
        recipeId: change.recipeId
      })
      merged[weight] = { ...change, recipeFingerprint }
    } else if (merged[weight] && current?.repoPath !== repoPath) {
      // Another checkout: the size's recipe is read and pinned again from there.
      const size = merged[weight]
      merged[weight] = {
        ...size,
        recipeFingerprint: await port.recipeFingerprint({
          name: params.pool,
          repoPath,
          recipeId: size.recipeId
        })
      }
    }
  }
  return Object.keys(merged).length > 0 ? { sizes: merged } : {}
}

function budgetOf(params: SetParams, current: HostPool | null): { budget?: PoolBudget } {
  const budget = params.budget === undefined ? current?.budget : params.budget
  return budget ? { budget } : {}
}

/** Declares a pool or changes the fields given. Members keep running; new limits apply from now. */
export async function setHostPool(
  runtime: OrcaRuntimeService,
  params: SetParams,
  ctx: OwnerContext
): Promise<HostPool> {
  refuseNonOwner(ctx)
  const db = runtime.getOrchestrationDb()
  const current = getHostPool(db, params.pool)
  const repoPath = params.repoPath ?? current?.repoPath
  const recipeId = params.recipeId ?? current?.recipeId
  if (!repoPath || !recipeId) {
    throw new OrchestrationError(
      'invalid_argument',
      `A new pool needs --repo (the checkout whose orca.yaml declares the recipe) and --recipe.`
    )
  }
  const sourceChanged =
    !!current && (current.repoPath !== repoPath || current.recipeId !== recipeId)
  // Trust was given to what the pool ran then; another repo or recipe starts from none again
  // unless a person gives it.
  const kept = sourceChanged && !isPersonCaller(ctx) ? 'none' : current?.trust
  const trust = params.trust ?? kept ?? 'none'
  if (trust !== 'none' && trust !== current?.trust && !isPersonCaller(ctx)) {
    throw new OrchestrationError(
      'forbidden',
      `Giving pool ${params.pool}'s members ${trust} trust is done by a person in the Orca app or on a paired phone, not from the CLI or an agent. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const port = hostPoolRecipes()
  if (!port) {
    throw new OrchestrationError('unsupported', 'This Orca cannot run pool recipes.')
  }
  const recipeFingerprint = await port.recipeFingerprint({ name: params.pool, repoPath, recipeId })
  const effectiveTrust =
    current && current.recipeFingerprint !== recipeFingerprint && !isPersonCaller(ctx)
      ? 'none'
      : trust
  const pool: HostPool = {
    name: params.pool,
    repoPath,
    recipeId,
    // The recipe is read now and pinned: what runs later is what you declared.
    recipeFingerprint,
    trust: effectiveTrust,
    maxMembers: params.maxMembers ?? current?.maxMembers ?? 2,
    memberMaxWorkers:
      params.memberMaxWorkers === undefined
        ? (current?.memberMaxWorkers ?? null)
        : params.memberMaxWorkers,
    idleSuspendSeconds: params.idleSuspendSeconds ?? current?.idleSuspendSeconds ?? 900,
    accepts: params.accepts ?? current?.accepts ?? ['light', 'heavy'],
    labels: params.labels ?? current?.labels ?? {},
    ...(await pinnedSizes(port, params, current, repoPath)),
    ...budgetOf(params, current)
  }
  writeHostPool(db, pool)
  if (current && current.memberMaxWorkers !== pool.memberMaxWorkers) {
    syncPoolMemberLimits(db, pool)
  }
  armPoolSweep(runtime)
  return pool
}

/** Pools with their members, waiting starts and the room their recipe reports now. */
export async function listHostPoolStatus(
  runtime: OrcaRuntimeService,
  name?: string
): Promise<HostPoolListResult> {
  const db = runtime.getOrchestrationDb()
  const pools = listHostPools(db).filter((pool) => !name || pool.name === name)
  return {
    pools: await Promise.all(
      pools.map(async (pool) => {
        const read = await readPoolHeadroom(pool, POOL_HEADROOM_LIST_MAX_AGE_MS).then(
          (headroom) => ({ headroom, error: null }),
          (error: unknown) => ({
            headroom: null,
            error: errorMessage(error)
          })
        )
        return {
          pool,
          members: listPoolMembers(db, pool.name).map(
            ({ recipeResult: _result, ...member }) => member
          ),
          waiting: waitingStarts(pool.name),
          headroom: read.headroom,
          ...(read.error ? { headroomError: read.error } : {})
        }
      })
    )
  }
}

/** Removes a pool; its members are destroyed first when asked, else it must have none left. */
export async function removeHostPool(
  runtime: OrcaRuntimeService,
  params: RemoveParams,
  ctx: OwnerContext
): Promise<{ removed: string; destroyed: number }> {
  refuseNonOwner(ctx)
  const db = runtime.getOrchestrationDb()
  const pool = getHostPool(db, params.pool)
  if (!pool) {
    throw new OrchestrationError('not_found', `No pool ${params.pool}.`)
  }
  const members = listPoolMembers(db, pool.name)
  if (members.length > 0 && !params.destroyMembers) {
    throw new OrchestrationError(
      'invalid_argument',
      `Pool ${pool.name} still has ${members.length} member(s); pass --destroy-members to remove them with it.`
    )
  }
  // Decided in the placement step, so no start picks or grows a member while it goes.
  return serializedPlacement(async () => {
    const now = listPoolMembers(db, pool.name)
    const changing = now.filter((m) => ['creating', 'resuming', 'suspending'].includes(m.state))
    if (changing.length > 0) {
      throw new OrchestrationError(
        'busy',
        `Pool ${pool.name} has members changing state (${changing.map((m) => `${m.instanceId} ${m.state}`).join(', ')}); try again shortly.`
      )
    }
    const loads = countHostLoads(
      db,
      now.flatMap((m) => m.environmentId ?? [])
    )
    const working = now.filter((m) => m.environmentId && (loads.get(m.environmentId) ?? 0) > 0)
    if (working.length > 0) {
      throw new OrchestrationError(
        'busy',
        `Pool ${pool.name} still runs work on ${working.map((m) => m.instanceId).join(', ')}; stop or move it first (their volumes are deleted with them).`
      )
    }
    for (const member of now) {
      const unsaved = member.environmentId ? await memberWorkNotSaved(member.environmentId) : null
      if (unsaved) {
        throw new OrchestrationError(
          'busy',
          `Pool ${pool.name} member ${member.instanceId} still holds work not saved on this coordinator (${unsaved}); its volume goes with it.`
        )
      }
      await destroyMember(runtime, pool, member)
    }
    deleteHostPool(db, pool.name)
    return { removed: pool.name, destroyed: now.length }
  })
}
