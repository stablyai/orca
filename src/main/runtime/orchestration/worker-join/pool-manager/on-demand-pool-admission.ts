import type { OrchestrationDb } from '../../db/orchestration-db'
import type {
  JoinablePool,
  JoinLinkSummary
} from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import { onDemandSettings } from '../../../../../shared/orchestration/worker-join/pool-on-demand-settings'
import { WORKER_JOIN_ERROR_CODES as CODES } from '../../../../../shared/orchestration/worker-join/worker-join-methods'
import { activePoolMembers, listJoinedWorkers } from '../joined-worker-store'
import { isPoolManagerHost } from './pool-manager-hosts'
import { claimPodToken } from './pool-pod-tokens'
import {
  ON_DEMAND_SEAT_SLACK,
  POOL_MANAGER_LABEL,
  POOL_MANAGER_LINK_LABEL
} from './pool-manager-role'

export type OnDemandJoin = {
  pool: string
  accepts: JoinablePool['accepts']
  labels: Record<string, string>
  maxWorkers: number | null
  manager?: { replaces: string[] }
  /** Gives the pod's one-time token back when the join fails before it is admitted. */
  releasePodToken?: () => void
}

/**
 * A join of an on-demand pool. The manager joins only with its own link (the chart mounts it into
 * the manager alone), so a worker pod cannot claim the role; pods are capped at max pods. A pod
 * joins only as the pod the manager made, with that pod's one-time token, which the join retires.
 */
export function onDemandJoin(
  db: OrchestrationDb,
  declared: JoinablePool,
  join: {
    link: JoinLinkSummary
    role: 'pool-manager' | undefined
    installationId: string
    name: string
    podToken: string | undefined
    pendingSeats: number
    /** Agents this pod runs at once (the pool's agents per pod); null with Auto: its size decides. */
    slots?: number | null
  },
  isConnected: (tunnelId: string) => boolean
): OnDemandJoin | string {
  const pool = declared.name
  const managerLink = join.link.label === POOL_MANAGER_LINK_LABEL
  if ((join.role === 'pool-manager') !== managerLink) {
    return CODES.linkInvalid
  }
  const members = activePoolMembers(db, pool)
  const managers = members.filter((w) => isPoolManagerHost(db, w.environmentId))
  if (join.role === 'pool-manager') {
    if (managers.some((w) => isConnected(w.tunnelId) && w.installationId !== join.installationId)) {
      return CODES.installationActive
    }
    return {
      pool,
      accepts: [],
      labels: { [POOL_MANAGER_LABEL]: pool },
      maxWorkers: null,
      manager: { replaces: managers.map((w) => w.environmentId) }
    }
  }
  // A pod's name is its volume's and its row's: no other installation may take it.
  if (members.some((w) => w.name === join.name && w.installationId !== join.installationId)) {
    return CODES.installationActive
  }
  // Disconnected rows (deleted pods, volumes kept for a reattach) hold no seat.
  const live = members.filter(
    (w) => isConnected(w.tunnelId) && !isPoolManagerHost(db, w.environmentId)
  ).length
  if (live + join.pendingSeats >= onDemandSettings(declared).maxPods + ON_DEMAND_SEAT_SLACK) {
    return CODES.poolFull
  }
  // Last, so no refusal above leaves the token taken.
  const releasePodToken = claimPodToken(pool, join.name, join.podToken, (madeAtMs) =>
    // Retired rows too: a host removed in Orca while its pod still runs used its token all the same.
    listJoinedWorkers(db).some(
      (w) => w.pool === pool && w.name === join.name && Date.parse(w.joinedAt) >= madeAtMs
    )
  )
  if (!releasePodToken) {
    return CODES.linkInvalid
  }
  return {
    pool,
    accepts: declared.accepts,
    labels: { ...declared.labels, pool },
    maxWorkers: join.slots ?? null,
    releasePodToken
  }
}
