import { posix } from 'node:path'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { HostSelector } from '#shared/orchestration/hosts/host-selector'
import type { OrchestrationDb } from '../db/orchestration-db'
import { OrchestrationError } from '../orchestration-error'
import { selectorOnDemandPool } from '../worker-join/pool-manager/on-demand-pool-placement'
import { activePoolMembers, listJoinedWorkers } from '../worker-join/joined-worker-store'
import { isConnected } from '../worker-join/pool-manager/pool-pod-members'
import { isPoolManagerHost } from '../worker-join/pool-manager/pool-manager-hosts'
import { linkedCheckout } from '../db/hosts/host-repo-store'

/** How a pool pod gets a job's worktree: a clone of the job's repo, through the credential gateway. */
export type PoolJobSeed = {
  pool: string
  hostRepo: string
  /** This coordinator's checkout the repo is linked to on a member of the pool. */
  checkout: string
  /** Where the clone goes on the pod (the job's `path:` worktree). */
  path: string
}

/** The checkout a repo is linked to on any member the pool has or had: its pods are one machine. */
export function poolRepoCheckout(
  db: OrchestrationDb,
  pool: string,
  hostRepo: string
): string | null {
  for (const member of listJoinedWorkers(db)) {
    const checkout =
      member.pool === pool ? linkedCheckout(db, member.environmentId, hostRepo) : null
    if (checkout) {
      return checkout
    }
  }
  return null
}

/** How a pod of the pool clones the job's worktree, or why none can. */
function seedOrWhy(
  db: OrchestrationDb,
  pool: string,
  worktree: string,
  hostRepo: string | undefined
): PoolJobSeed | string {
  const path = worktree.startsWith('path:') ? worktree.slice('path:'.length) : null
  if (!path || !posix.isAbsolute(path) || posix.normalize(path) !== path || path === '/') {
    return 'A pod clones the job’s repo only into --worktree path:<absolute path>; or run the job with --with <dispatch> in a worker that has it.'
  }
  if (!hostRepo) {
    return 'Pass --repo <host repo> so the pod clones it through the credential gateway.'
  }
  const checkout = poolRepoCheckout(db, pool, hostRepo)
  if (!checkout) {
    return `Link ${hostRepo} on a member of the pool first (orca orchestration host-repo-link --host <member> --host-repo ${hostRepo} --repo <repo here>), so the credential gateway serves its git.`
  }
  return { pool, hostRepo, checkout, path }
}

/**
 * A job on an on-demand pool needs a member with its worktree; a pod without it clones the job's
 * repo there first, so a new pod takes the job like one that has it. Refused at once when no
 * connected member has it and no pod can clone it (no --repo, no `path:` worktree, or the repo is
 * linked on no member of the pool). Null: place as usual, on members that have it.
 */
export async function poolJobSeed(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  },
  selector: HostSelector,
  worktree: string,
  hostRepo: string | undefined,
  hasWorktree: (environmentId: string) => Promise<boolean>
): Promise<PoolJobSeed | null> {
  const pool = selectorOnDemandPool(runtime, selector)
  if (!pool) {
    return null
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const seed = seedOrWhy(db, pool.name, worktree, hostRepo)
  if (typeof seed !== 'string') {
    return seed
  }
  const members = activePoolMembers(db, pool.name).filter(
    (w) => !isPoolManagerHost(db, w.environmentId) && isConnected(w)
  )
  const found = await Promise.all(members.map((w) => hasWorktree(w.environmentId)))
  if (found.some(Boolean)) {
    return null
  }
  throw new OrchestrationError(
    'placement_refused',
    `No connected member of pool ${pool.name} has worktree ${worktree}, and a pod begins without it. ${seed} No effects were applied.`,
    { effectsApplied: false }
  )
}
