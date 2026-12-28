import {
  getOrcadSshDeployment,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshConnection } from '../../ssh/connection/ssh-connection'
import { probeManagedOrcadTunnel } from './orcad-managed-tunnel-resume'
import { ensureManagedOrcadServing } from './orcad-managed-serving'
import {
  noteManagedOrcadTunnelsLoaded,
  onForgetManagedOrcadAutomaticFailures
} from './orcad-managed-loaded-state'
import { OrcadManagedTunnelManager } from './orcad-managed-tunnel-manager'
import { buildOnBindableLocalPort } from './orcad-managed-tunnel-local-port'
import { isRuntimeEnvironmentManuallyDisconnected } from '../../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import { getRemoteRuntimeSharedControlAnsweredAt } from '../../runtime/environments/connections/runtime-environment-shared-control-answers'
import {
  getSshConnectionManager,
  getSshTargetRegistryStore
} from '../../ssh/targets/ssh-target-registry'
import { verifyManagedOrcadTunnelIdentity } from './orcad-managed-tunnel-identity'
import {
  MANAGED_ORCAD_TUNNEL_TARGETING,
  type OrcadTunnelStartChecks
} from './orcad-managed-tunnel-target'
import {
  liveManagedOrcadPairingRepairDeps,
  ManagedOrcadPairingRepairs,
  pairingRevisionOf
} from './orcad-managed-pairing-repair'
import {
  buildWithPairingRepair,
  type ManagedOrcadPairingRecovery
} from './orcad-managed-tunnel-pairing-recovery'

const managedTunnels = new OrcadManagedTunnelManager({
  getConnectionManager: getSshConnectionManager,
  getTargetStore: getSshTargetRegistryStore,
  targeting: MANAGED_ORCAD_TUNNEL_TARGETING,
  ensureServing: (input) =>
    ensureManagedOrcadServing({
      ...input,
      probe: probeManagedOrcadTunnel,
      answeredAt: getRemoteRuntimeSharedControlAnsweredAt
    })
})

const pairingRepairs = new Map<string, ManagedOrcadPairingRepairs>()

function pairingRecovery(userDataPath: string): ManagedOrcadPairingRecovery {
  let repairs = pairingRepairs.get(userDataPath)
  if (!repairs) {
    repairs = new ManagedOrcadPairingRepairs(liveManagedOrcadPairingRepairDeps(userDataPath))
    pairingRepairs.set(userDataPath, repairs)
  }
  return {
    resolve: async (environmentId) => await resolveEnvironment(userDataPath, environmentId),
    repairs,
    ensure: (environment) =>
      managedTunnels.ensure(
        environment,
        async () => await resolveEnvironmentOrNull(userDataPath, environment.id)
      )
  }
}

/** Return stored credentials: tunnel repair may have replaced the pairing. */
export async function ensureOrcadManagedTunnel(
  userDataPath: string,
  selector: string
): Promise<KnownRuntimeEnvironment> {
  const { id } = await resolveEnvironment(userDataPath, selector)
  await buildOnBindableLocalPort(userDataPath, id, () =>
    buildWithPairingRepair(pairingRecovery(userDataPath), id, (environment) =>
      managedTunnels.ensure(
        environment,
        async () => await resolveEnvironmentOrNull(userDataPath, id)
      )
    )
  )
  return await resolveEnvironment(userDataPath, id)
}

export async function rebuildOrcadManagedTunnel(
  userDataPath: string,
  selector: string
): Promise<'built' | 'repaired'> {
  const { id } = await resolveEnvironment(userDataPath, selector)
  return buildOnBindableLocalPort(userDataPath, id, () =>
    buildWithPairingRepair(pairingRecovery(userDataPath), id, (environment) =>
      managedTunnels.rebuild(
        environment,
        async () => await resolveEnvironmentOrNull(userDataPath, id)
      )
    )
  )
}

export function rebuildOrcadManagedTunnelOverLiveSsh(
  userDataPath: string,
  environment: KnownRuntimeEnvironment
): Promise<void> {
  return managedTunnels.rebuildOverLiveSsh(environment, () =>
    resolveEnvironmentOrNull(userDataPath, environment.id)
  )
}

/** Reprove pinned-server refusal before repair; foreign servers must fail identity validation. */
export function recoverRefusedManagedOrcadPairing(
  userDataPath: string,
  environmentId: string
): Promise<'built' | 'repaired'> {
  return rebuildOrcadManagedTunnel(userDataPath, environmentId)
}

const tunnelRechecks = new Map<string, Promise<'built' | 'repaired'>>()

/** Another server answered: find the paired one's current port, keeping a tunnel that reaches it. */
export function recheckManagedOrcadTunnel(
  userDataPath: string,
  environmentId: string
): Promise<'built' | 'repaired'> {
  const pending = tunnelRechecks.get(environmentId)
  if (pending) {
    return pending
  }
  const recheck = (async () => {
    const environment = await resolveEnvironment(userDataPath, environmentId)
    const identity = await verifyManagedOrcadTunnelIdentity(environment)
    if (identity.verdict === 'verified') {
      return 'built'
    }
    // A rebuild would open SSH again, also after the user disconnected during the check above.
    const targetId = getOrcadSshDeployment(environment)?.sshTargetId
    if (
      !targetId ||
      isRuntimeEnvironmentManuallyDisconnected(environmentId) ||
      getSshConnectionManager()?.getState(targetId)?.status !== 'connected'
    ) {
      throw new Error('This host is not connected, so its Orca server was not looked for.')
    }
    return rebuildOrcadManagedTunnel(userDataPath, environmentId)
  })().finally(() => tunnelRechecks.delete(environmentId))
  tunnelRechecks.set(environmentId, recheck)
  return recheck
}

/** Ignore failures belonging to older pairing revisions. */
export async function managedOrcadPairingFailureStands(
  userDataPath: string,
  environmentId: string
): Promise<boolean> {
  const environment = await resolveEnvironmentOrNull(userDataPath, environmentId)
  return (
    environment !== null &&
    (pairingRepairs
      .get(userDataPath)
      ?.standingFailure(environmentId, pairingRevisionOf(environment)) ?? null) !== null
  )
}

onForgetManagedOrcadAutomaticFailures((userDataPath, environmentId) =>
  pairingRepairs.get(userDataPath)?.forgetFailures(environmentId)
)

async function resolveEnvironmentOrNull(userDataPath: string, id: string) {
  try {
    return await resolveEnvironment(userDataPath, id)
  } catch {
    return null
  }
}

export function verifyManagedTunnelServing(environment: KnownRuntimeEnvironment) {
  return managedTunnels.verifyServing(environment)
}

// System SSH forwards have independent processes and can outlive Orca.
export function shutdownOrcadManagedTunnels(): Promise<void> {
  return managedTunnels.shutdown()
}

export function recoverOrcadManagedTunnelsAfterHostResume(
  userDataPath: string,
  options: { attempts: number; timeoutMs: number }
): Promise<void> {
  return managedTunnels.recoverAfterHostResume({
    ...options,
    resolveEnvironment: async (environmentId) =>
      await resolveEnvironmentOrNull(userDataPath, environmentId)
  })
}

noteManagedOrcadTunnelsLoaded({
  shutdown: shutdownOrcadManagedTunnels,
  close: (environmentId) => closeOrcadManagedTunnel(environmentId),
  recoverAfterHostResume: recoverOrcadManagedTunnelsAfterHostResume
})

export function startOrcadManagedTunnel(
  environmentId: string,
  target: SshTarget,
  connection: SshConnection,
  remotePort: number,
  checks?: OrcadTunnelStartChecks
): Promise<number> {
  return managedTunnels.start(environmentId, target, connection, remotePort, checks)
}

export const captureOrcadManagedTunnelClose = managedTunnels.captureClose

export function closeOrcadManagedTunnel(environmentId: string): Promise<void> {
  return managedTunnels.close(environmentId)
}

export function closeOrcadManagedTunnelsForTarget(targetId: string): Promise<void> {
  return managedTunnels.closeTarget(targetId)
}
