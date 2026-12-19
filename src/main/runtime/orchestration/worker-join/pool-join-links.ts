import type { OrchestrationDb } from '../db/orchestration-db'
import type {
  CoordinatorJoinEndpoint,
  JoinablePool
} from '../../../../shared/orchestration/worker-join/worker-join-contract'
import { poolMode } from '../../../../shared/orchestration/worker-join/pool-on-demand-settings'
import { mintJoinLink } from './join-link-store'
import { POOL_MANAGER_LINK_LABEL } from './pool-manager/pool-manager-role'

/** A pool's join link, and for an on-demand pool its manager's own link (no pod may claim the role). */
export function mintPoolLinks(
  db: OrchestrationDb,
  pool: JoinablePool,
  coordinator: CoordinatorJoinEndpoint
): { link: string; managerLink: string | null } {
  const link = mintJoinLink(db, { kind: 'pool', pool: pool.name, trust: pool.trust }, coordinator)
  if (poolMode(pool) !== 'on-demand') {
    return { link: link.link, managerLink: null }
  }
  const manager = mintJoinLink(
    db,
    { kind: 'pool', pool: pool.name, trust: 'none', label: POOL_MANAGER_LINK_LABEL },
    coordinator
  )
  return { link: link.link, managerLink: manager.link }
}
