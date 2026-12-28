import type { OrchestrationDb } from '../db/orchestration-db'
import { readServerLease } from '../db/federation/federation-lease-store'
import { removedHostName } from '../db/fleet/fleet-event-store'
import { onPoolMemberChange, type PoolMemberChange } from '../db/hosts/host-pool-member-observers'
import { onHostStateWritten } from '../db/hosts/host-state-observers'
import { onPlacementWait, ROOM_WAIT, type PlacementWaitNote } from '../hosts/host-placement-wait'
import {
  onWorkerMoved,
  type MovedWorker
} from '../../rpc/methods/orchestration/worker/move/worker-superseded-hooks'
import type {
  FederationLeaseEvent,
  FederationServerLease
} from '#shared/orchestration/federation/federation-lease-contract'
import type { FleetEventInput } from '#shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { onPoolPodChange, type PoolPodChange } from '../worker-join/pool-manager/pool-pod-changes'
import { noteFleetChanged, recordFleetEvent } from './fleet-event-bus'
import { isFleetDashboardOn } from './fleet-dashboard-switch'

type RecorderRuntime = Parameters<typeof isFleetDashboardOn>[0] & {
  readonly parts: {
    readonly orchestration: {
      getOrchestrationDb(): OrchestrationDb
      getFederationLeases(): {
        subscribe(listener: (event: FederationLeaseEvent) => void): () => void
      }
    }
  }
}

const NO_IDS = { environmentId: null, name: null, pool: null, dispatchId: null }

/** Host lease transitions as fleet events; dispatch-level lease events are left to the workers list. */
export function leaseEventToFleet(event: FederationLeaseEvent): FleetEventInput | null {
  const host = (lease: FederationServerLease) => ({
    ...NO_IDS,
    environmentId: lease.environmentId,
    name: lease.environmentName ?? lease.environmentId
  })
  switch (event.kind) {
    case 'server_suspect':
      return { ...host(event.lease), kind: 'host_suspect' }
    case 'server_recovered':
      return { ...host(event.lease), kind: 'host_live' }
    case 'server_away':
      return { ...host(event.lease), kind: 'host_away', reason: event.lease.awayReason }
    case 'server_woke':
      return { ...host(event.lease), kind: 'host_woke' }
    case 'server_restarted':
      return { ...host(event.lease), kind: 'host_restarted' }
    case 'server_lost':
      return { ...host(event.lease), kind: 'host_lost', reason: event.lease.lostReason }
    case 'server_left':
      return { ...host(event.lease), kind: 'host_left' }
    case 'dispatch_lost':
    case 'dispatch_recovered':
    case 'dispatch_restarted':
    case 'dispatch_zombie_seen':
      // Worker-level: the workers list shows these; the snapshot re-reads on the change note.
      return null
  }
}

/** A host's fleet name, also after it left or was removed. */
export function hostName(db: OrchestrationDb, environmentId: string | null): string | null {
  if (environmentId === null) {
    return null
  }
  return (
    readServerLease(db, environmentId)?.environmentName ??
    removedHostName(db, environmentId) ??
    environmentId
  )
}

export function moveToFleet(db: OrchestrationDb, move: MovedWorker): FleetEventInput {
  return {
    ...NO_IDS,
    kind: move.kind === 'resuming' ? 'worker_resumed' : 'worker_moved',
    environmentId: move.toEnvironmentId,
    name: move.toName,
    dispatchId: move.toDispatchId,
    fromName: move.fromName || hostName(db, move.fromEnvironmentId),
    fromDispatchId: move.fromDispatchId,
    toName: move.toName,
    turn: move.turn
  }
}

export function poolChangeToFleet(change: PoolMemberChange): FleetEventInput | null {
  const base = {
    ...NO_IDS,
    environmentId: change.environmentId,
    name: change.instanceId,
    pool: change.pool,
    reason: change.sizeClass ?? null
  }
  if (change.to === 'removed') {
    return { ...base, kind: 'pool_member_removed' }
  }
  if (change.to === 'suspended' && change.from?.includes('suspending')) {
    return { ...base, kind: 'pool_member_suspended' }
  }
  if (change.to === 'failed') {
    return { ...base, kind: 'pool_member_failed' }
  }
  if (change.to === 'ready' && change.from?.includes('creating')) {
    return { ...base, kind: 'pool_member_created' }
  }
  if (change.to === 'ready' && change.from?.includes('resuming')) {
    return { ...base, kind: 'pool_member_resumed' }
  }
  return null
}

/** An on-demand pool's pod made or deleted, under the same kinds as a recipe pool's members. */
export function podChangeToFleet(change: PoolPodChange): FleetEventInput {
  return {
    ...NO_IDS,
    kind: change.change === 'created' ? 'pool_member_created' : 'pool_member_removed',
    environmentId: change.environmentId,
    name: change.pod,
    pool: change.pool,
    reason: change.reason
  }
}

export function waitToFleet(note: PlacementWaitNote): FleetEventInput {
  return {
    ...NO_IDS,
    kind: note.kind === 'queued' ? 'start_queued' : 'start_blocked',
    pool: note.pool === null || note.pool === ROOM_WAIT ? null : note.pool,
    reason: note.reason
  }
}

/** Connects the fleet log to the hooks liveness, moves, pools and placement already expose. */
export function installFleetEventRecorder(runtime: RecorderRuntime): () => void {
  const db = () => runtime.parts.orchestration.getOrchestrationDb()
  // Off means off: nothing is written while the owner has the Fleet page turned off.
  const record = (input: FleetEventInput | null) => {
    if (input && isFleetDashboardOn(runtime)) {
      recordFleetEvent(db(), input)
    }
  }
  const stops = [
    runtime.parts.orchestration.getFederationLeases().subscribe((event) => {
      record(leaseEventToFleet(event))
      noteFleetChanged()
    }),
    onWorkerMoved((moveDb, move) => {
      if (isFleetDashboardOn(runtime)) {
        recordFleetEvent(moveDb, moveToFleet(moveDb, move))
      }
    }),
    onPoolMemberChange((change) => record(poolChangeToFleet(change))),
    onPoolPodChange((change) => record(podChangeToFleet(change))),
    onPlacementWait((note) => record(waitToFleet(note))),
    // Facts and placed needs change a host's room with no transition; open dashboards re-read.
    onHostStateWritten(() => noteFleetChanged())
  ]
  return () => stops.forEach((stop) => stop())
}
