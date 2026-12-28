import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationError } from '../orchestration-error'
import { endHostDrain } from '../db/hosts/host-drain-store'
import { clearFleetRole, readFleetRoles, writeFleetRole } from '../db/hosts/host-fleet-role-store'
import { listPoolMembers } from '../db/hosts/host-pool-store'
import { getJoinedWorker } from '../worker-join/joined-worker-store'
import { refuseWhenWorkerFleetOff } from '../federation/worker-fleet-switch'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'
import type { HostFleetRoleResult } from '#shared/orchestration/hosts/host-fleet-role-contract'
import { requireFleetOwner, type FleetActionContext } from './fleet-owner-gate'
import { beginHostDrain } from './fleet-host-drain'
import { noteFleetChanged } from './fleet-event-bus'

function notForTheCoordinator(host: string): void {
  if (host === COORDINATOR_HOST_ID) {
    throw new OrchestrationError(
      'invalid_argument',
      'This coordinator is always a fleet worker for light work; set what it accepts with host-set. No effects were applied.',
      { effectsApplied: false }
    )
  }
}

/** A host that is a worker by joining or as a pool member leaves the way it came. */
function refuseJoinedOrMember(runtime: OrcaRuntimeService, environmentId: string, name: string) {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  if (getJoinedWorker(db, environmentId)?.state === 'joined') {
    throw new OrchestrationError(
      'invalid_argument',
      `${name} joined with a worker join link: remove it in Fleet, or run \`orca leave\` on it. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  if (listPoolMembers(db).some((m) => m.environmentId === environmentId)) {
    throw new OrchestrationError(
      'invalid_argument',
      `${name} is a pool member; its pool decides when it goes. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}

/**
 * Makes an already paired host a fleet worker as well as a remote host: placement may start
 * workers there. The owner's own act, like raising trust; bound to the current pairing.
 */
export async function makeHostFleetWorker(
  runtime: OrcaRuntimeService,
  params: { host: string },
  ctx: FleetActionContext
): Promise<HostFleetRoleResult> {
  refuseWhenWorkerFleetOff(runtime, 'Using a host as a fleet worker')
  requireFleetOwner(ctx, 'Using a host as a fleet worker')
  notForTheCoordinator(params.host)
  const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(params.host)
  if (!server.peerFingerprint) {
    throw new OrchestrationError(
      'invalid_argument',
      `${server.name} has no pairing fingerprint to bind the role to; pair it again first. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const before = readFleetRoles(db, new Map([[server.environmentId, server.peerFingerprint]]))
  writeFleetRole(db, server.environmentId, 'worker', server.peerFingerprint)
  // Taken back while it was leaving: the drain its leaving started ends too, not the owner's own.
  const was = before.get(server.environmentId)
  if (was?.role === 'stopping' && was.drainOwned) {
    endHostDrain(db, server.environmentId)
  }
  noteFleetChanged()
  return { environmentId: server.environmentId, name: server.name, fleetRole: 'worker' }
}

/**
 * The host stops being a fleet worker and stays a remote host. New work stops at once; its
 * workers move away (or finish) first, and the host is remote only once nothing runs there.
 * Lowering, so the CLI and agents may do it too.
 */
export async function stopHostAsWorker(
  runtime: OrcaRuntimeService,
  params: { host: string }
): Promise<HostFleetRoleResult> {
  refuseWhenWorkerFleetOff(runtime, 'Stopping a fleet worker')
  notForTheCoordinator(params.host)
  const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(params.host)
  refuseJoinedOrMember(runtime, server.environmentId, server.name)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const role = readFleetRoles(db, new Map([[server.environmentId, server.peerFingerprint]])).get(
    server.environmentId
  )
  if (role === undefined) {
    // A role left under an older pairing means nothing now; clear it so it cannot come back.
    clearFleetRole(db, server.environmentId)
    return { environmentId: server.environmentId, name: server.name, fleetRole: 'remote' }
  }
  if (role.role === 'stopping') {
    return { environmentId: server.environmentId, name: server.name, fleetRole: 'stopping' }
  }
  // Refused for new work at once; the drain moves its workers away. A drain the owner already had
  // running is theirs: settling leaves it.
  writeFleetRole(db, server.environmentId, 'stopping', server.peerFingerprint)
  const started = await beginHostDrain(runtime, server.environmentId)
  writeFleetRole(db, server.environmentId, 'stopping', server.peerFingerprint, started)
  noteFleetChanged()
  return { environmentId: server.environmentId, name: server.name, fleetRole: 'stopping' }
}
