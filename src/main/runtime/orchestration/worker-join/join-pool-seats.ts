import type { LeaseSourceRuntime } from '../hosts/host-lease-states'
import type { JoinLinkSummary } from '#shared/orchestration/worker-join/worker-join-contract'
import { WORKER_JOIN_ERROR_CODES as CODES } from '#shared/orchestration/worker-join/worker-join-methods'
import { poolMode } from '#shared/orchestration/worker-join/pool-on-demand-settings'
import type { OrchestrationDb } from '../db/orchestration-db'
import { getJoinablePool } from '../db/hosts/joinable-pool-store'
import { onDemandJoin } from './pool-manager/on-demand-pool-admission'
import { poolPodSlots } from './pool-manager/pool-pod-slots'
import {
  activeMemberByInstallation,
  activePoolMembers,
  countActiveMembers
} from './joined-worker-store'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { HelloPayloadValue } from './worker-tunnel-handshake'

export type JoinRuntime = {
  parts: {
    orchestration: Pick<
      OrcaRuntimeService['parts']['orchestration'],
      'getOrchestrationDb' | 'resolveOrchestrationWorkerServer'
    >
  }
} & LeaseSourceRuntime

export type JoinHello = Extract<HelloPayloadValue, { mode: 'join' }>

export type PoolSettings = {
  pool: string | null
  accepts: ('light' | 'heavy')[]
  labels: Record<string, string>
  maxWorkers: number | null
  /** Counted as its own old seat; holds only once the pairing proves the same runtime. */
  rejoinSeat?: { maxMembers: number }
  /** On temporary disk, the same pod restarted empty: its old, disconnected member, whose seat it takes. */
  staleMember?: { environmentId: string; tunnelId: string }
  /** The pool's manager: takes no work and no trust; its earlier, disconnected rows are forgotten. */
  manager?: { replaces: string[] }
  /** An on-demand pod's one-time token, given back when this join fails. */
  releasePodToken?: () => void
}

// Joins still pairing hold their seat, so concurrent joins through one pool link cannot overfill it.
const pendingSeats = new Map<string, number>()

export function reserveSeat(pool: string | null): () => void {
  if (pool === null) {
    return () => undefined
  }
  pendingSeats.set(pool, (pendingSeats.get(pool) ?? 0) + 1)
  return () => {
    const left = (pendingSeats.get(pool) ?? 1) - 1
    if (left > 0) {
      pendingSeats.set(pool, left)
    } else {
      pendingSeats.delete(pool)
    }
  }
}

/** Seats and settings for a pool link; a refusal code when the pool is gone or full. */
export function poolSettings(
  runtime: JoinRuntime,
  link: JoinLinkSummary,
  hello: JoinHello,
  isConnected: (tunnelId: string) => boolean
): PoolSettings | string {
  const { installationId } = hello.facts
  const { pool } = link
  if (pool === null) {
    return { pool: null, accepts: ['light', 'heavy'], labels: {}, maxWorkers: null }
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const declared = getJoinablePool(db, pool)
  if (!declared) {
    return CODES.poolUnknown
  }
  if (poolMode(declared) === 'on-demand') {
    return onDemandJoin(
      db,
      declared,
      {
        link,
        role: hello.facts.role,
        installationId,
        name: hello.facts.name,
        podToken: hello.facts.podToken,
        pendingSeats: pendingSeats.get(pool) ?? 0,
        slots: poolPodSlots(declared, hello.facts.name)
      },
      isConnected
    )
  }
  if (hello.facts.role === 'pool-manager') {
    return CODES.poolNotOnDemand
  }
  const stale =
    declared.persistentStorage === false
      ? activePoolMembers(db, pool).find(
          (w) =>
            w.name === hello.facts.name &&
            w.installationId !== installationId &&
            !isConnected(w.tunnelId)
        )
      : undefined
  const rejoining = activeMemberByInstallation(db, installationId)?.pool === pool || stale ? 1 : 0
  const pending = pendingSeats.get(pool) ?? 0
  if (countActiveMembers(db, pool) + pending - rejoining >= declared.maxMembers) {
    return CODES.poolFull
  }
  return {
    pool,
    accepts: declared.accepts,
    labels: { ...declared.labels, pool },
    maxWorkers: declared.memberMaxWorkers,
    ...(rejoining ? { rejoinSeat: { maxMembers: declared.maxMembers } } : {}),
    ...(stale
      ? { staleMember: { environmentId: stale.environmentId, tunnelId: stale.tunnelId } }
      : {})
  }
}

/** A seat counted as a rejoin, now without that discount: this join's own reservation aside. */
export function rejoinOverfills(db: OrchestrationDb, settings: PoolSettings): boolean {
  if (!settings.pool || !settings.rejoinSeat) {
    return false
  }
  const others = (pendingSeats.get(settings.pool) ?? 1) - 1
  return countActiveMembers(db, settings.pool) + others >= settings.rejoinSeat.maxMembers
}
