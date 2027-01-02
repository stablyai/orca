/** The orchestrator's view of a distro's host: ready, or readied for an automatic step. */
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { wslMoveJournalKey } from '#shared/wsl-move/wsl-move-cutover'
import type { WslMoveHostReadiness } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'
import { prepareWslMoveHost } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-host-readiness'
import { wslHostAddRefusal } from '../../wsl/host-lifecycle/add-and-remove/wsl-host-add-admission'
import { wslHostsAcceptNewWork } from '../../wsl/host-lifecycle/wsl-host-gate'
import { wslHostLeftOff } from '../../wsl/host-lifecycle/connecting/wsl-host-launch-connect'
import { readSettledConfirmedRunningWslDistros } from '../../wsl/discovery/wsl-background-distro-gate'
import type { WslHostService } from '../../wsl/host-lifecycle/wsl-host-service'
import { getWslHostService } from '../../wsl/host-lifecycle/wsl-host-service-instance'
import { defaultWslOrcadEnvironmentId } from '../../wsl/orcad/wsl-orcad-deploy'
import { isRuntimeEnvironmentManuallyDisconnected } from '../../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import { wslHostRemovalPending } from './wsl-move-host-connect'

// The pairing is saved, under the store's lock, before the status shows ready.
const READY_STATUS_WAIT_MS = 30_000
/** One running list answers all distros checked together. Every connect and add still refuses to boot. */
const RUNNING_LIST_SHARED_MS = 30_000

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

/** A connect returns before its ready status shows, which would then read as a new host waking. */
async function connectUntilReadyShows(
  service: WslHostService,
  environmentId: string,
  request: { noBoot: true; background: true }
): Promise<void> {
  await service.connect(environmentId, request)
  const showsReady = (): boolean =>
    service
      .getStatuses()
      .some((status) => status.environmentId === environmentId && status.state === 'ready')
  if (showsReady()) {
    return
  }
  let stopListening = (): void => {}
  const shown = new Promise<void>((resolve) => {
    stopListening = service.onStatusesChanged(() => showsReady() && resolve())
  })
  await withTimeout(shown, READY_STATUS_WAIT_MS, undefined).finally(() => stopListening())
}

export function prepareWslMoveOrchestratorHost(
  userDataPath: string,
  distro: string,
  stillWanted: () => boolean,
  nobodyActed: boolean,
  connectOnly = false
): Promise<WslMoveHostReadiness> {
  const service = getWslHostService()
  if (!service) {
    return Promise.resolve('failed')
  }
  const environmentId = defaultWslOrcadEnvironmentId(distro)
  return prepareWslMoveHost(
    {
      ...(nobodyActed
        ? {
            readRunningDistros: (target: string) =>
              readSettledConfirmedRunningWslDistros(
                target,
                performance.now() - RUNNING_LIST_SHARED_MS
              )
          }
        : {}),
      isHostReady: isWslMoveHostReady,
      removalPending: async () => await wslHostRemovalPending(userDataPath, distro),
      hasHost: async () => (await service.recordForEnvironment(environmentId)) !== null,
      keptDisconnected: async () => {
        const record = nobodyActed ? await service.recordForEnvironment(environmentId) : null
        if (!connectOnly || !record) {
          return disconnectedByUser(distro) || record?.connectOnLaunch === false
        }
        const status = service.getStatuses().find((host) => host.environmentId === environmentId)
        return disconnectedByUser(distro) || wslHostLeftOff(record, status) !== null
      },
      connect: (_distro, request) => connectUntilReadyShows(service, environmentId, request),
      // Re-checked here: a block learned after the step began must still stop the add.
      add: () =>
        wslHostsAcceptNewWork()
          ? service.add({ distro, startIfStopped: false, noBoot: true })
          : Promise.resolve(wslHostAddRefusal('disabled', 'newWorkPaused'))
    },
    distro,
    stillWanted,
    connectOnly
  )
}
