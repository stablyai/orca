// What the fleet already tells this coordinator (leases, placement waits, settled Dispatches, finished
// Runs), as the sightings fleet automation rules are matched against.
import type { FederationLeaseEvent } from '#shared/orchestration/federation/federation-lease-contract'
import type { FleetTriggerFact } from '#shared/automation-fleet-triggers'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { getStoredHost } from '../../runtime/orchestration/db/hosts/host-registry-store'
import {
  onDispatchSettled,
  type DispatchSettlement
} from '../../runtime/orchestration/db/worker-dispatch/worker-settle-observers'
import {
  onCoordinatorRunFinished,
  type CoordinatorRun
} from '../../runtime/orchestration/db/coordinator-runs/coordinator-run-store'
import {
  onPlacementWait,
  ROOM_WAIT,
  type PlacementWaitNote
} from '../../runtime/orchestration/hosts/host-placement-wait'
import { hostName } from '../../runtime/orchestration/fleet-dashboard/fleet-event-recorder'
import { noteFleetTriggerSighting, type FleetTriggerSighting } from './fleet-trigger-bus'

/** A full pool starts at most one sighting per this long, however many starts wait on it. */
export const POOL_FULL_QUIET_MS = 10 * 60_000
const MAX_TEXT = 1_000

type SightingRuntime = {
  readonly parts: {
    readonly orchestration: {
      getOrchestrationDb(): OrchestrationDb
      getFederationLeases(): {
        subscribe(listener: (event: FederationLeaseEvent) => void): () => void
      }
    }
  }
}

function poolOf(db: OrchestrationDb, environmentId: string): string | null {
  if (environmentId === COORDINATOR_HOST_ID) {
    return null
  }
  return getStoredHost(db, environmentId)?.labels.pool ?? null
}

function nameOf(db: OrchestrationDb, environmentId: string): string {
  return environmentId === COORDINATOR_HOST_ID
    ? COORDINATOR_HOST_ID
    : (hostName(db, environmentId) ?? environmentId)
}

/**
 * Host and worker sightings from one lease event. `offline` is the hosts last seen offline: a host
 * going away then lost is one offline, and only a host seen offline comes back.
 */
export function leaseSightings(
  db: () => OrchestrationDb,
  event: FederationLeaseEvent,
  offline: Set<string>,
  now: number
): FleetTriggerSighting[] {
  const host = (environmentId: string, kind: 'host_offline' | 'host_back', why: string) => ({
    event: kind,
    read: (): FleetTriggerFact => {
      const name = nameOf(db(), environmentId)
      return {
        event: kind,
        key: `${kind}:${environmentId}:${now}`,
        subject: `host:${environmentId}`,
        host: name,
        pool: poolOf(db(), environmentId),
        occurredAt: now,
        text: `Host ${name} ${why}.`
      }
    }
  })
  switch (event.kind) {
    case 'server_away':
    case 'server_lost': {
      const id = event.lease.environmentId
      if (offline.has(id)) {
        return []
      }
      offline.add(id)
      const why =
        event.kind === 'server_lost'
          ? `was lost (${event.lease.lostReason ?? 'no answer'})`
          : `went away (${event.lease.awayReason ?? 'no answer'})`
      return [host(id, 'host_offline', why)]
    }
    case 'server_woke':
    case 'server_recovered':
    case 'server_restarted': {
      const id = event.lease.environmentId
      if (!offline.delete(id)) {
        return []
      }
      return [host(id, 'host_back', 'is back online')]
    }
    case 'dispatch_lost': {
      const { dispatchId, environmentId } = event.lease
      return [
        {
          event: 'worker_stuck',
          read: () => {
            const name = nameOf(db(), environmentId)
            return {
              event: 'worker_stuck',
              key: `worker_stuck:${dispatchId}:${now}`,
              subject: `worker:${dispatchId}`,
              host: name,
              pool: poolOf(db(), environmentId),
              dispatchId,
              occurredAt: now,
              text: `Worker ${dispatchId} on ${name} stopped answering.`
            }
          }
        }
      ]
    }
    case 'server_left':
      offline.delete(event.lease.environmentId)
      return []
    case 'server_suspect':
    case 'dispatch_restarted':
    case 'dispatch_recovered':
    case 'dispatch_zombie_seen':
      return []
  }
}

/** A start that waits on, or was refused by, a full pool; null for room waits and other refusals. */
export function poolFullSighting(
  note: PlacementWaitNote,
  lastSeen: Map<string, number>,
  now: number
): FleetTriggerSighting | null {
  const pool = note.pool
  if (pool === null || pool === ROOM_WAIT) {
    return null
  }
  const last = lastSeen.get(pool)
  if (last !== undefined && now - last < POOL_FULL_QUIET_MS) {
    return null
  }
  lastSeen.set(pool, now)
  return {
    event: 'pool_full',
    read: () => ({
      event: 'pool_full',
      key: `pool_full:${pool}:${now}`,
      subject: `pool:${pool}`,
      host: null,
      pool,
      occurredAt: now,
      text: `${note.kind === 'queued' ? 'A start is waiting' : 'A start was refused'}: ${note.reason}`.slice(
        0,
        MAX_TEXT
      )
    })
  }
}

type DispatchRow = {
  environment_id: string | null
  last_failure: string | null
  title: string | null
  creator: string | null
  settled: number
}

// settled re-reads the write the settle observer saw, which an outer rollback may have undone.
const DISPATCH_SQL = `SELECT COALESCE(r.environment_id, f.environment_id) AS environment_id,
    r.last_failure AS last_failure, COALESCE(t.display_name, t.task_title) AS title,
    COALESCE(d.creator_orca_session_id, r.creator_orca_session_id) AS creator,
    (d.status IN ('completed', 'failed', 'circuit_broken')
      OR r.worker_state IN ('succeeded', 'failed', 'stopped', 'abandoned')
      OR (r.worker_state IS NULL AND r.status NOT IN ('pending', 'dispatched'))) AS settled
  FROM (SELECT ? AS id) x
  LEFT JOIN dispatch_contexts d ON d.id = x.id
  LEFT JOIN remote_dispatches r ON r.dispatch_id = x.id
  LEFT JOIN federated_dispatches f ON f.dispatch_id = x.id
  LEFT JOIN tasks t ON t.id = COALESCE(d.task_id, r.task_id)`

export function settledSighting(
  db: () => OrchestrationDb,
  settled: DispatchSettlement,
  now: number
): FleetTriggerSighting {
  const event = settled.outcome === 'succeeded' ? 'worker_finished' : 'worker_failed'
  return {
    event,
    read: () => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query's columns are exactly DispatchRow's.
      const row = db().db.prepare(DISPATCH_SQL).get(settled.dispatchId) as DispatchRow | undefined
      if (row?.settled !== 1) {
        return null
      }
      const environmentId = row.environment_id ?? COORDINATOR_HOST_ID
      const name = nameOf(db(), environmentId)
      const task = row.title ? ` (${row.title})` : ''
      const why = event === 'worker_failed' && row.last_failure ? `: ${row.last_failure}` : ''
      return {
        event,
        key: `${event}:${settled.dispatchId}`,
        subject: `worker:${settled.dispatchId}`,
        host: name,
        pool: poolOf(db(), environmentId),
        dispatchId: settled.dispatchId,
        ...(row.creator ? { creatorSessionId: row.creator } : {}),
        occurredAt: now,
        text: `Worker ${settled.dispatchId}${task} on ${name} ${
          event === 'worker_finished' ? 'finished' : 'failed'
        }${why}.`.slice(0, MAX_TEXT)
      }
    }
  }
}

export function pipelineSighting(
  db: () => OrchestrationDb,
  run: CoordinatorRun,
  now: number
): FleetTriggerSighting {
  return {
    event: 'pipeline_finished',
    read: () => {
      // An outer rollback may have undone the finish the observer saw.
      if (db().coordinatorRuns.getCoordinatorRun(run.id)?.status !== run.status) {
        return null
      }
      return {
        event: 'pipeline_finished',
        key: `pipeline_finished:${run.id}`,
        subject: `pipeline:${run.id}`,
        host: null,
        pool: null,
        occurredAt: now,
        text: `Run ${run.id} ${run.status}: ${run.spec}`.slice(0, MAX_TEXT)
      }
    }
  }
}

/** Connects fleet automation rules to what the fleet already reports here. */
export function installFleetTriggerSightings(runtime: SightingRuntime): () => void {
  const db = () => runtime.parts.orchestration.getOrchestrationDb()
  const offline = new Set<string>()
  const poolsSeen = new Map<string, number>()
  const note = (sighting: FleetTriggerSighting | null) => {
    if (sighting) {
      noteFleetTriggerSighting(sighting)
    }
  }
  const stops = [
    runtime.parts.orchestration
      .getFederationLeases()
      .subscribe((event) => leaseSightings(db, event, offline, Date.now()).forEach(note)),
    onPlacementWait((wait) => note(poolFullSighting(wait, poolsSeen, Date.now()))),
    onDispatchSettled((settled) => note(settledSighting(db, settled, Date.now()))),
    onCoordinatorRunFinished((run) => note(pipelineSighting(db, run, Date.now())))
  ]
  return () => stops.forEach((stop) => stop())
}
