/** The move driver's connected WSL host: the distro's server, reached through its paired runtime. */
import { encodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import { getPreferredPairingOffer } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { findWslHostDeployment } from '#shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { orcadMigrationDestinationFor } from '../../managed-server/lifecycle/orcad-runtime-conversion-wiring'
import { ensureWslMoveDestinationBrowserLogins } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-browser-cookie-copy'
import { loadBrowserHub } from '../../browser/hub/browser-hub-loader'
import type { WslMoveHost } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import { commitRemoteOrcadMigrationCatalog } from '../../managed-server/migration/catalog/orcad-migration-catalog-client'
import { listRemoteOrcadRepositories } from '../../managed-server/migration/linking/orcad-server-repositories'
import { stageRemoteOrcadMigrationBlobChunk } from '../../managed-server/migration/transfers/orcad-migration-chunk-client'
import { listRemoteOrcadFolderCatalog } from '../../managed-server/migration/linking/orcad-server-folder-workspaces'
import { waitOutWslStopWindow } from '../../wsl/discovery/wsl-distro-stop-window'
import { getWslHostService } from '../../wsl/host-lifecycle/wsl-host-service-instance'
import { defaultWslOrcadEnvironmentId } from '../../wsl/orcad/wsl-orcad-deploy'
import { getRuntimeEnvironmentStatus } from '../../runtime/environments/status/runtime-environment-status-probe'
import {
  connectWslMoveHostService,
  wslMoveHostServerState,
  type WslMoveHostConnectMode
} from './wsl-move-host-connect'
import { wslMoveHostHolding } from './wsl-move-host-holding'

export async function connectWslMoveHost(
  userDataPath: string,
  distro: string,
  mode: WslMoveHostConnectMode
): Promise<WslMoveHost | 'no-answer' | null> {
  const service = getWslHostService()
  const environmentId = defaultWslOrcadEnvironmentId(distro)
  if (!service || !(await connectWslMoveHostService(service, userDataPath, distro, mode))) {
    return null
  }
  const { activeBrowserRoutePartitionOrcaProfileId, wslHostBrowserRouteStorage } =
    await loadBrowserHub()
  const { environment: saved, notCarried } = await ensureWslMoveDestinationBrowserLogins({
    resolveEnvironment: async () => await resolveEnvironment(userDataPath, environmentId),
    resaveConnection: () => service.resaveConnection(environmentId),
    orcaProfileId: activeBrowserRoutePartitionOrcaProfileId,
    resolveHostStorage: wslHostBrowserRouteStorage
  })
  const status = await getRuntimeEnvironmentStatus(userDataPath, environmentId)
  if (!status.ok) {
    return 'no-answer'
  }
  // A connect can start a new server; the saved id is still the last one's until this answer is stored.
  const environment = { ...saved, runtimeId: status.result.runtimeId }
  const pairingCode = encodePairingOffer(getPreferredPairingOffer(environment))
  // Pausing its terminals looks like the distro stopping; that wait must not use up a call's connect limit.
  const beforeConnect = (): Promise<void> => waitOutWslStopWindow(distro)
  const answered = { expectedRuntimeId: environment.runtimeId }
  const options = { ...answered, beforeConnect }
  const distroGuid =
    (await findWslHostDeployment(userDataPath, environmentId))?.distroId ?? undefined
  return {
    environmentId,
    name: environment.name,
    ...(distroGuid ? { distroGuid } : {}),
    capabilities: status.result.capabilities ?? [],
    ...wslMoveHostServerState(service, environmentId),
    ...(notCarried ? { browserLoginsNotCarried: notCarried } : {}),
    catalog: orcadMigrationDestinationFor(environment, beforeConnect),
    // No wait here: the windows are locked, and the proof that nothing runs must stay fresh.
    commitWithBlobs: (manifest, expectedBlobs) =>
      commitRemoteOrcadMigrationCatalog(pairingCode, manifest, { ...answered, expectedBlobs }),
    blobs: {
      stageChunk: (request) => stageRemoteOrcadMigrationBlobChunk(pairingCode, request, options)
    },
    readHolding: async () => {
      const [repositories, folders] = await Promise.all([
        listRemoteOrcadRepositories(pairingCode, options),
        listRemoteOrcadFolderCatalog(pairingCode, options)
      ])
      return wslMoveHostHolding(repositories, folders.folderWorkspaces)
    }
  }
}
