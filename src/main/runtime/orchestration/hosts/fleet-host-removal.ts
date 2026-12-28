import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { classifyRuntimeEnvironmentHost } from '#shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import {
  COORDINATOR_HOST_ID,
  HOST_REMOVE_ERROR_CODES,
  type HostRemoveResult
} from '#shared/orchestration/hosts/host-registry-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../../rpc/core'
import { isPersonCaller } from '../../rpc/methods/orchestration/access/worker-approval-access'
import { OrchestrationError } from '../orchestration-error'
import { listActiveHostWork } from '../db/hosts/host-load'
import { endHostDrain, startHostDrain } from '../db/hosts/host-drain-store'
import { getJoinedWorker, removalRetiresInstallation } from '../worker-join/joined-worker-store'
import { coordinatorWorkerTunnels } from '../worker-join/coordinator-worker-tunnels-instance'
import { readHostLeaseStates } from './host-lease-states'
import { retireFleetHost } from './fleet-host-retirement'
import { fenceHostWork } from './fleet-host-fencing'

const NO_EFFECTS = { effectsApplied: false }

export type HostRemoveContext = Pick<
  RpcContext,
  'caller' | 'orchestrationCaller' | 'clientKind' | 'clientCapabilities'
>

/**
 * The app and a paired phone may remove any gone host. The orca CLI proves no person (whatever its
 * environment says), so it may remove only a host that runs nothing, never stop workers to do it.
 * Agent sessions and paired Orcas may not remove hosts at all.
 */
function refuseCaller(ctx: HostRemoveContext, force: boolean): boolean {
  if (isPersonCaller(ctx)) {
    return true
  }
  if (ctx.caller?.kind !== 'local-cli' || ctx.orchestrationCaller !== undefined) {
    throw new OrchestrationError(
      'forbidden',
      'Removing a host is done in the Orca app, on a paired phone or with the orca CLI, not by an agent or another Orca. No effects were applied.',
      NO_EFFECTS
    )
  }
  if (force) {
    throw new OrchestrationError(
      'forbidden',
      'Stopping workers to remove a host is done in the Orca app or on a paired phone. No effects were applied.',
      NO_EFFECTS
    )
  }
  return false
}

function busyError(name: string, working: number): OrchestrationError {
  return new OrchestrationError(
    HOST_REMOVE_ERROR_CODES.busy,
    `${name} still runs ${working} worker${working === 1 ? '' : 's'}. Remove it with them to stop them (they show as stopped in Fleet history). No effects were applied.`,
    { ...NO_EFFECTS, workers: working }
  )
}

async function resolveRemovableHost(
  runtime: OrcaRuntimeService,
  host: string
): Promise<{ environmentId: string; name: string }> {
  if (host === COORDINATOR_HOST_ID) {
    throw new OrchestrationError(
      'invalid_argument',
      'This coordinator cannot remove itself. No effects were applied.',
      NO_EFFECTS
    )
  }
  const server = await runtime.parts.orchestration
    .resolveOrchestrationWorkerServer(host)
    .catch(() => null)
  if (!server) {
    throw new OrchestrationError(
      'not_found',
      `No fleet host is named ${host}. No effects were applied.`,
      NO_EFFECTS
    )
  }
  if (server.sharedHost) {
    throw new OrchestrationError(
      'invalid_argument',
      `${server.name} is an agent shared with this computer; its owner stops sharing it. No effects were applied.`,
      NO_EFFECTS
    )
  }
  return { environmentId: server.environmentId, name: server.name }
}

/** Only a plain pairing goes here; one an SSH or WSL service manages is removed where it is managed. */
async function refuseManagedPairing(environmentId: string, name: string): Promise<void> {
  const paired = (await listEnvironments(getAppEnvironment().getPath('userData'))).find(
    (environment) => environment.id === environmentId
  )
  if (paired && classifyRuntimeEnvironmentHost(paired).kind !== 'network') {
    throw new OrchestrationError(
      'invalid_argument',
      `${name} is reached through SSH or WSL; remove it in Settings > Servers. No effects were applied.`,
      NO_EFFECTS
    )
  }
}

/**
 * The owner removes a fleet host that is gone: a joined worker, a pool pod or a paired server.
 * Refused while its lease is live; refused while it runs workers unless forced (app or phone only),
 * which stops them here first (they settle as stopped in the history).
 */
export async function removeFleetHost(
  runtime: OrcaRuntimeService,
  params: { host: string; force?: boolean },
  ctx: HostRemoveContext
): Promise<HostRemoveResult> {
  const force = params.force === true
  const person = refuseCaller(ctx, force)
  const { environmentId, name } = await resolveRemovableHost(runtime, params.host)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const joined = getJoinedWorker(db, environmentId)
  const tunnelOpen =
    joined?.state === 'joined' && coordinatorWorkerTunnels()?.isConnected(joined.tunnelId) === true
  if (readHostLeaseStates(runtime).get(environmentId) === 'live' || tunnelOpen) {
    throw new OrchestrationError(
      HOST_REMOVE_ERROR_CODES.live,
      `${name} is live. Remove only a host that is gone; stop it or let it leave first. No effects were applied.`,
      NO_EFFECTS
    )
  }
  const lease = readHostLeaseStates(runtime).get(environmentId)
  if (!person && lease !== 'lost' && lease !== 'left') {
    // Away, suspect or never probed may be a laptop asleep or up: only a person removes that for good.
    throw new OrchestrationError(
      'forbidden',
      `${name} may only be asleep; remove it in the Orca app or on a paired phone. No effects were applied.`,
      NO_EFFECTS
    )
  }
  if (!force && listActiveHostWork(db, environmentId).length > 0) {
    throw busyError(name, listActiveHostWork(db, environmentId).length)
  }
  // Nothing new is placed there while the checks below await; retiring ends the drain.
  const drained = startHostDrain(db, environmentId)
  try {
    await refuseManagedPairing(environmentId, name)
  } catch (error) {
    if (drained) {
      endHostDrain(db, environmentId)
    }
    throw error
  }
  // Checked again after the last await: a start may have landed meanwhile.
  const working = listActiveHostWork(db, environmentId).length
  if (working > 0 && !force) {
    if (drained) {
      endHostDrain(db, environmentId)
    }
    throw busyError(name, working)
  }
  const fencedWorkers = working > 0 ? fenceHostWork(runtime, environmentId, name) : 0
  await retireFleetHost(runtime, environmentId, {
    reason: 'owner',
    // An on-demand pod joins only with its pool's one-time pod token: its installation stays free.
    revokeInstallation: removalRetiresInstallation(db, joined),
    joined,
    fencedWorkers,
    requirePairingRemoved: true
  })
  return { environmentId, name, removed: true, fencedWorkers }
}
