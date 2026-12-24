import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationError } from '../orchestration-error'
import { listHostPools, listPoolMembers } from '../db/hosts/host-pool-store'
import { readProjectLimit } from '../db/hosts/host-work-needs-store'
import {
  HostSelectorError,
  parseHostSelector,
  type HostSelector
} from '../../../../shared/orchestration/hosts/host-selector'
import { reportsLogins } from '../../../../shared/orchestration/hosts/host-agent-fit'
import { workerAccountAgentOf } from '../../../../shared/orchestration/worker-accounts/worker-account-grant'
import type { PlacementCandidate } from '../../../../shared/orchestration/hosts/host-placement'
import type { PoolMemberUse } from '../../../../shared/orchestration/hosts/host-pool-limits'
import type { WorkWeight } from '../../../../shared/orchestration/hosts/host-registry-contract'
import {
  planSpread,
  type PlanPool,
  type SpreadAssignment,
  type SpreadTask
} from '../../../../shared/orchestration/hosts/spread-planner'
import type { PlanAccount } from '../../../../shared/orchestration/hosts/spread-accounts'
import { spreadSelector } from '../../../../shared/orchestration/hosts/spread-presets'
import type { SpreadPlanParams } from '../../../../shared/rpc-contract/orchestration/orchestration-spread-params'
import { listRegisteredHosts } from './host-registry'
import { readLocalLogins } from './host-logins'
import { withHostFits, withInFlight } from './host-fit-inputs'
import { startNeeds } from './host-start-needs'
import { observedRamMib } from '../db/hosts/work-usage-store'
import { projectKeysFor, projectWorkerCount } from './project-worker-limit'
import { POOL_HEADROOM_PLAN_MAX_AGE_MS, readPoolHeadroom } from './pools/host-pool-growth'
import { workerAccountCandidates } from '../worker-accounts/worker-account-candidates'
import { onDemandPlanPools } from '../worker-join/pool-manager/on-demand-pool-placement'

type PlanParams = ReturnType<typeof SpreadPlanParams.parse>

export type SpreadPlan = {
  on: string
  sweptAt: string
  assignments: SpreadAssignment[]
  /** What the sweep could not read (a pool's quota), which the plan went on without. */
  notes: string[]
}

const RUNNING = new Set(['creating', 'ready', 'resuming', 'suspending', 'destroying'])

async function planPools(runtime: OrcaRuntimeService, notes: string[]): Promise<PlanPool[]> {
  const db = runtime.getOrchestrationDb()
  const recipePools = await Promise.all(
    listHostPools(db).map(async (pool) => {
      const members = listPoolMembers(db, pool.name).filter((m) => m.state !== 'failed')
      const uses: PoolMemberUse[] = members.map((m) => ({
        sizeClass: m.sizeClass ?? null,
        running: RUNNING.has(m.state)
      }))
      const suspended: Partial<Record<WorkWeight, number>> = {}
      for (const m of members) {
        if (m.state === 'suspended' && m.sizeClass) {
          suspended[m.sizeClass] = (suspended[m.sizeClass] ?? 0) + 1
        }
      }
      let growthBlocked: string | undefined
      const headroom = await readPoolHeadroom(pool, POOL_HEADROOM_PLAN_MAX_AGE_MS).catch(
        (error: unknown) => {
          // Fail closed: a pool whose quota cannot be read does not grow in the plan.
          growthBlocked = `pool ${pool.name}: quota not read (${errorMessage(error)})`
          notes.push(growthBlocked)
          return null
        }
      )
      return {
        name: pool.name,
        trust: pool.trust,
        accepts: pool.accepts,
        labels: pool.labels,
        sizes: pool.sizes,
        budget: pool.budget,
        maxMembers: pool.maxMembers,
        memberMaxWorkers: pool.memberMaxWorkers,
        members: uses,
        activeMembers: members.length,
        suspended,
        headroom,
        ...(growthBlocked ? { growthBlocked } : {})
      }
    })
  )
  return [...recipePools, ...onDemandPlanPools(runtime)]
}

async function planAccountsInput(
  runtime: OrcaRuntimeService,
  tasks: PlanParams['tasks']
): Promise<Map<string, PlanAccount[]>> {
  const agents = new Set(
    tasks.flatMap((t) => {
      const agent = workerAccountAgentOf(t.agent)
      return t.account && agent ? [agent] : []
    })
  )
  if (agents.size === 0) {
    return new Map()
  }
  const snapshot = await runtime.getAccountsSnapshot()
  return new Map(
    [...agents].map((agent) => [agent, workerAccountCandidates(snapshot, agent, () => false)])
  )
}

type Sweep = {
  at: number
  settled: boolean
  logins: boolean
  hosts: Promise<PlacementCandidate[]>
}

// One sweep at a time: plans that arrive while one runs (or just after) share it, so a burst of
// --spread commands asks every host once.
let lastSweep: Sweep | null = null
const SWEEP_REUSE_MS = 3_000

function sweepHosts(runtime: OrcaRuntimeService, logins: boolean): Promise<PlacementCandidate[]> {
  const now = Date.now()
  const reusable =
    lastSweep !== null &&
    (lastSweep.logins || !logins) &&
    (!lastSweep.settled || now - lastSweep.at <= SWEEP_REUSE_MS)
  if (lastSweep && reusable) {
    return lastSweep.hosts
  }
  const hosts = listRegisteredHosts(runtime, { refresh: 'always', logins })
  const sweep: Sweep = { at: now, settled: false, logins, hosts }
  lastSweep = sweep
  hosts.then(
    () => {
      // Young from when it answered, not when it began.
      sweep.at = Date.now()
      sweep.settled = true
    },
    () => {
      if (lastSweep === sweep) {
        lastSweep = null
      }
    }
  )
  return hosts
}

/**
 * One fresh sweep of the fleet (every live host asked about itself now, each pool's quota read
 * from its recipe), then the pure plan: where each task would go and why, or why not. Nothing is
 * started or held; the starts re-check each pick when they run.
 */
export async function buildSpreadPlan(
  runtime: OrcaRuntimeService,
  params: PlanParams
): Promise<SpreadPlan> {
  const on = spreadSelector(params.spread)
  let selector: HostSelector
  try {
    selector = parseHostSelector(on)
  } catch (error) {
    if (error instanceof HostSelectorError) {
      throw new OrchestrationError(
        'invalid_argument',
        `--spread ${params.spread}: ${error.message}`
      )
    }
    throw error
  }
  const db = runtime.getOrchestrationDb()
  const needsLogins = params.tasks.some((t) => reportsLogins(t.agent))
  const notes: string[] = []
  const [hosts, coordinatorLogins, pools, accounts] = await Promise.all([
    sweepHosts(runtime, needsLogins),
    needsLogins ? readLocalLogins() : Promise.resolve(null),
    planPools(runtime, notes),
    planAccountsInput(runtime, params.tasks)
  ])
  const repos = new Set(params.tasks.map((t) => t.repo ?? ''))
  const hostsByLocality = new Map<string, PlacementCandidate[]>(
    [...repos].map((repo) => [
      repo,
      withInFlight(db, withHostFits(db, hosts, { hostRepo: repo || null }))
    ])
  )
  const tasks: SpreadTask[] = params.tasks.map((t, index) => {
    const { weight, needs } = startNeeds(t, (kind) => observedRamMib(db, kind))
    return {
      index,
      weight,
      needs,
      agent: t.agent ?? null,
      projectKeys: t.repo ? projectKeysFor(db, t.repo) : [],
      localityKey: t.repo ?? '',
      ...(t.account ? { account: t.account } : {})
    }
  })
  const projects = new Map<string, { max: number; running: number }>()
  for (const key of new Set(tasks.flatMap((t) => t.projectKeys))) {
    const max = readProjectLimit(db, key)
    if (max !== null) {
      projects.set(key, { max, running: projectWorkerCount(db, key) })
    }
  }
  const assignments = planSpread(tasks, {
    on,
    selector,
    hostsByLocality,
    pools,
    projects,
    coordinatorLogins,
    accounts
  })
  return { on, sweptAt: new Date().toISOString(), assignments, notes }
}
