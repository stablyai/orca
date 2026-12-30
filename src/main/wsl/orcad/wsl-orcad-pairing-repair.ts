/** Use the managed SSH repair gate for refused WSL enrollment: serialize, cap attempts and require the pinned host key. Read new offers inside the local distro. */
import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  findWslHostDeployment,
  refreshWslHostPairing
} from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { readActiveManagedOrcadReadiness } from '../../managed-server/lifecycle/orcad-managed-bound-port'
import {
  ManagedOrcadPairingRepairs,
  type ManagedOrcadPairingRepairDeps
} from '../../managed-server/lifecycle/orcad-managed-pairing-repair'

import { OrcadManagedPairingRepairFailedError } from '../../managed-server/lifecycle/orcad-managed-pairing-repair-failure'
import { notifyManagedOrcadPairingRepaired } from '../../managed-server/lifecycle/orcad-managed-pairing-repaired-listener'
import type { WslOrcadHostTarget } from './wsl-orcad-host-target'
import { type WslOrcadHostTransport, createWslOrcadHostTransport } from './wsl-orcad-host-transport'
import { endWithWslSetUp } from './wsl-orcad-set-up-stop-fence'
import type { WslOrcadPairingRecovery } from './wsl-orcad-pairing-identity'
import {
  assertBackgroundStillRunning,
  assertNoBackgroundStopAtSpawn,
  isBackgroundFenced,
  proveBackgroundRunningNow
} from './wsl-orcad-background-stop-fences'

type WslOrcadHostAccess = { target: WslOrcadHostTarget; connection: WslOrcadHostTransport }

export function liveWslOrcadPairingRepairDeps(
  userDataPath: string
): ManagedOrcadPairingRepairDeps<WslOrcadHostAccess> {
  const record = async (environmentId: string) => {
    const found = await findWslHostDeployment(userDataPath, environmentId)
    if (!found) {
      throw new OrcadManagedPairingRepairFailedError('this server is not a WSL host')
    }
    return found
  }
  return {
    resolve: async (environmentId) => await resolveEnvironment(userDataPath, environmentId),
    connect: async (environment: KnownRuntimeEnvironment) => {
      const target: WslOrcadHostTarget = {
        kind: 'wsl',
        id: environment.id,
        distro: (await record(environment.id)).distro,
        label: environment.name
      }
      // A no-boot connect's repair runs after its deploy, under its still-held stop fence. A
      // terminate nothing has reported yet leaves no note or mark, so each wsl.exe (a loop's too)
      // first proves the distro runs: a live loop's answer, else a running list.
      const connection = createWslOrcadHostTransport({ target, outsideSetUp: true })
      if (isBackgroundFenced(target.distro)) {
        connection.gateSpawns(
          () => assertNoBackgroundStopAtSpawn(target.distro),
          (requestedAt) => proveBackgroundRunningNow(target.distro, requestedAt)
        )
      }
      endWithWslSetUp(target.distro, connection)
      return { target, connection }
    },
    readReadiness: async (access) => {
      try {
        // A dial the terminate killed may precede this repair: a background one re-proves first.
        await assertBackgroundStillRunning(access.target.distro)
        return await readActiveManagedOrcadReadiness(access)
      } finally {
        access.connection.dispose()
      }
    },
    ports: async (environment) => {
      const found = await findWslHostDeployment(userDataPath, environment.id)
      return found ? { localPort: found.localPort, remotePort: found.remotePort } : null
    },
    refresh: async (environmentId, pairingCode) => {
      const { localPort, remotePort } = await record(environmentId)
      return (
        await refreshWslHostPairing(userDataPath, environmentId, {
          pairingCode,
          localPort,
          remotePort
        })
      ).environment
    },
    repaired: notifyManagedOrcadPairingRepaired,
    now: Date.now
  }
}

/** One gate per desktop, so the cap and a standing failure hold across every WSL connect. */
export function createWslOrcadPairingRecovery(
  userDataPath: string,
  deps: ManagedOrcadPairingRepairDeps<WslOrcadHostAccess> = liveWslOrcadPairingRepairDeps(
    userDataPath
  )
): Omit<WslOrcadPairingRecovery, 'environmentId'> {
  return { repairs: new ManagedOrcadPairingRepairs(deps), resolve: deps.resolve }
}
