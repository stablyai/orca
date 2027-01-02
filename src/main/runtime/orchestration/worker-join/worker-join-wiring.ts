import type { OrcaRuntimeService } from '../../orca-runtime'
import { isWorkerFleetOn } from '../federation/worker-fleet-switch'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { loadOrCreateHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import {
  decodeWorkerJoinLink,
  type WorkerJoinLink
} from '#shared/orchestration/worker-join/worker-join-link'
import { isPrivateJoinAddress } from './coordinator-join-endpoint'
import { CoordinatorWorkerTunnels } from './coordinator-worker-tunnels'
import {
  coordinatorWorkerTunnels,
  setCoordinatorWorkerTunnels
} from './coordinator-worker-tunnels-instance'
import { createJoinAdmitter } from './coordinator-join-admission'
import { whenWorkerJoinHost, workerJoinHost, type WorkerJoinHost } from './worker-join-host'
import { readJoinFileLink, readWorkerJoinedState } from './worker-join-state'
import { listJoinedWorkers } from './joined-worker-store'
import { listJoinLinks } from './join-link-store'
import { WorkerTunnelClient, type WorkerTunnelTarget } from './worker-tunnel-client'
import { setWorkerRole } from './worker-role'
import { startOnDemandPools, stopOnDemandPools } from './pool-manager/on-demand-pool-controller'
import { stopFederationLiveness } from '../federation/lease/runtime-federation-leases'
import { podJoinToken } from './pool-manager/pool-manager-role'
import { announceCoordinatorTerm } from './coordinator-term'

let client: WorkerTunnelClient | null = null

/** Coordinator: accepts worker tunnels while the fleet is on. Worker: joins or resumes its tunnel
 *  once the host serves. Both sides are off while the worker fleet is off. */
export function wireWorkerJoin(runtime: OrcaRuntimeService): void {
  const tunnels: CoordinatorWorkerTunnels = new CoordinatorWorkerTunnels({
    enabled: () => isWorkerFleetOn(runtime),
    secretKey: () => workerJoinHost()?.keypair()?.secretKey ?? null,
    // The paired-server catalog lives where pool recipes keep it.
    admit: createJoinAdmitter(
      runtime,
      () => getAppEnvironment().getPath('userData'),
      (tunnelId) => tunnels.isConnected(tunnelId)
    )
  })
  setCoordinatorWorkerTunnels(tunnels)
  tunnels.install()
  startOnDemandPools(runtime)
  // HA: listening, and every tunnel handshake now carries this term.
  whenWorkerJoinHost(() => {
    void announceCoordinatorTerm().catch((error: unknown) =>
      console.warn(
        '[worker-join] could not announce the coordinator term:',
        error instanceof Error ? error.message : error
      )
    )
  })
  whenWorkerJoinHost((host) => {
    if (isWorkerFleetOn(runtime)) {
      startWorkerSideLogged(host)
      reopenForJoinedWorkers(runtime, host)
    }
  })
  followWorkerFleetSwitch(runtime)
}

/** After a restart the listener is where joined workers and unused join links dial, without a new link. */
function reopenForJoinedWorkers(runtime: OrcaRuntimeService, host: WorkerJoinHost): void {
  if (isAwaitingWorkers(runtime)) {
    void host
      .ensureNetworkExposure()
      .catch((error: unknown) =>
        console.warn(
          '[worker-join] could not listen where joined workers dial:',
          error instanceof Error ? error.message : error
        )
      )
  }
}

function isAwaitingWorkers(runtime: OrcaRuntimeService): boolean {
  try {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const now = Date.now()
    return (
      listJoinedWorkers(db).some((worker) => worker.state === 'joined') ||
      listJoinLinks(db).some(
        (link) =>
          link.revokedAt === null &&
          (link.expiresAt === null || Date.parse(link.expiresAt) > now) &&
          (link.maxUses === null || link.uses < link.maxUses)
      )
    )
  } catch {
    return false
  }
}

function startWorkerSideLogged(host: WorkerJoinHost): void {
  void startWorkerSide(host).catch((error: unknown) =>
    console.warn('[worker-join] could not start:', error instanceof Error ? error.message : error)
  )
}

/** The one place the fleet switch is followed at runtime: off stops what a start with it off never
 *  starts (leases, auto-resume, gateway pauses, the pool loop, tunnels both ways); on starts them
 *  as at startup. A joined worker keeps its joined state and rejoins when turned on again. */
function followWorkerFleetSwitch(runtime: OrcaRuntimeService): void {
  let store: ReturnType<OrcaRuntimeService['parts']['host']['requireStore']>
  try {
    store = runtime.parts.host.requireStore()
  } catch {
    // Headless serve without settings: its switch is the environment, fixed for the process.
    return
  }
  store.onSettingsChanged?.((updates) => {
    if (!('experimentalWorkerFleet' in updates)) {
      return
    }
    if (isWorkerFleetOn(runtime)) {
      runtime.parts.mail.ensureOrchestrationPeerMailRelay()
      startOnDemandPools(runtime)
      const host = workerJoinHost()
      if (host) {
        startWorkerSideLogged(host)
        reopenForJoinedWorkers(runtime, host)
      }
      return
    }
    stopFederationLiveness(runtime)
    stopOnDemandPools()
    coordinatorWorkerTunnels()?.closeAll()
    client?.stop()
    client = null
    setWorkerRole(false)
  })
}

function hasPublicAddress(link: WorkerJoinLink): boolean {
  return link.coordinator.addresses.some((address) => !isPrivateJoinAddress(address))
}

async function workerTarget(host: WorkerJoinHost): Promise<WorkerTunnelTarget | null> {
  const [state, link] = await Promise.all([
    readWorkerJoinedState(host.userDataPath),
    readJoinFileLink()
  ])
  if (state) {
    if (link && link.coordinator.publicKeyB64 !== state.coordinator.publicKeyB64) {
      console.warn(
        '[worker-join] The join file names another coordinator; this worker stays with its own. Run `orca leave` first.'
      )
    }
    return { mode: 'resume', state }
  }
  if (link && hasPublicAddress(link)) {
    console.warn('[worker-join] The join file names a public coordinator address; not joining.')
    return null
  }
  return link ? { mode: 'join', link } : null
}

/** A pool pod with its own one-time token joins with the join file again when its kept volume
 *  holds the state of a member the coordinator removed. */
async function podRejoinLink(): Promise<WorkerJoinLink | null> {
  if (!(await podJoinToken())) {
    return null
  }
  const link = await readJoinFileLink()
  return link && !hasPublicAddress(link) ? link : null
}

function startClient(host: WorkerJoinHost, target: WorkerTunnelTarget): void {
  client?.stop()
  setWorkerRole(true)
  client = new WorkerTunnelClient(target, {
    host,
    installationId: () => loadOrCreateHostInstallationId(host.userDataPath),
    rejoinLink: podRejoinLink
  })
  client.start()
}

async function startWorkerSide(host: WorkerJoinHost): Promise<void> {
  const target = await workerTarget(host)
  if (target) {
    startClient(host, target)
  }
}

/** `orca join`: joins now with this link, unless already joined. */
export async function joinWithLink(text: string): Promise<{ started: boolean; reason?: string }> {
  const host = workerJoinHost()
  const link = decodeWorkerJoinLink(text)
  if (!host || !link) {
    return { started: false, reason: host ? 'join_link_invalid' : 'worker_join_unavailable' }
  }
  if (hasPublicAddress(link)) {
    return { started: false, reason: 'join_public_address' }
  }
  if (await readWorkerJoinedState(host.userDataPath)) {
    return { started: false, reason: 'already_joined' }
  }
  startClient(host, { mode: 'join', link })
  return { started: true }
}

/** `orca leave`: closes the tunnel and forgets the coordinator; it removes the worker on its side. */
export async function leaveCoordinator(): Promise<{ left: boolean }> {
  const host = workerJoinHost()
  client?.stop()
  client = null
  setWorkerRole(false)
  if (!host || !(await readWorkerJoinedState(host.userDataPath))) {
    return { left: false }
  }
  const { clearWorkerJoinedState } = await import('./worker-join-state')
  await clearWorkerJoinedState(host.userDataPath)
  return { left: true }
}
