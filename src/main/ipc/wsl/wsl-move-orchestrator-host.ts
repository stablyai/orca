/** The orchestrator's view of a distro's host: ready, or readied for an automatic step. */
import { wslMoveJournalKey } from '../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveHostReadiness } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'
import { prepareWslMoveHost } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-host-readiness'
import { wslHostAddRefusal } from '../../wsl/host-lifecycle/wsl-host-add-admission'
import { wslHostsAcceptNewWork } from '../../wsl/host-lifecycle/wsl-host-gate'
import { getWslHostService } from '../../wsl/host-lifecycle/wsl-host-service-instance'
import { defaultWslOrcadEnvironmentId } from '../../wsl/orcad/wsl-orcad-deploy'
import { isRuntimeEnvironmentManuallyDisconnected } from '../runtime-environments/connectivity/runtime-environment-manual-disconnect'
import { wslHostRemovalPending } from './wsl-move-host-connect'

function disconnectedByUser(distro: string): boolean {
  return isRuntimeEnvironmentManuallyDisconnected(defaultWslOrcadEnvironmentId(distro))
}

export function isWslMoveHostReady(distro: string): boolean {
  // The host itself may still be up while the user keeps this app disconnected from it.
  if (disconnectedByUser(distro)) {
    return false
  }
  const key = wslMoveJournalKey(distro)
  return (
    getWslHostService()
      ?.getStatuses()
      .some((status) => wslMoveJournalKey(status.distro) === key && status.state === 'ready') ??
    false
  )
}

export function prepareWslMoveOrchestratorHost(
  userDataPath: string,
  distro: string,
  stillWanted: () => boolean,
  onTimer: boolean
): Promise<WslMoveHostReadiness> {
  const service = getWslHostService()
  if (!service) {
    return Promise.resolve('failed')
  }
  const environmentId = defaultWslOrcadEnvironmentId(distro)
  return prepareWslMoveHost(
    {
      isHostReady: isWslMoveHostReady,
      removalPending: async () => await wslHostRemovalPending(userDataPath, distro),
      hasHost: async () => (await service.recordForEnvironment(environmentId)) !== null,
      keptDisconnected: async () =>
        disconnectedByUser(distro) ||
        (onTimer && (await service.recordForEnvironment(environmentId))?.connectOnLaunch === false),
      connect: (_distro, request) => service.connect(environmentId, request),
      // Re-checked here: a block learned after the step began must still stop the add.
      add: () =>
        wslHostsAcceptNewWork()
          ? service.add({ distro, startIfStopped: false })
          : Promise.resolve(wslHostAddRefusal('disabled', 'newWorkPaused'))
    },
    distro,
    stillWanted
  )
}
