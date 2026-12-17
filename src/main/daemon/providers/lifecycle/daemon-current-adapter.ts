import { daemonDiedRespawnMessage } from '../../launch/daemon-exit-record'
import { takeDaemonAdoptionLeaseRelease } from '../../launch/daemon-endpoint-adoption'
import {
  attributeNextDaemonReplacement,
  clearAttributedDaemonReplacement
} from '../../launch/daemon-replacement-attribution'
import {
  getDaemonPidPath,
  type DaemonConnectionInfo,
  type DaemonSpawner
} from '../../launch/daemon-spawner'
import { trackDaemonRetired } from '../../observability/daemon-lifecycle-event'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonRespawnReason } from '../adapter/daemon-pty-adapter-options'
import { isDaemonRestartInFlight, LocalPtyProviderChangedError } from './daemon-restart-state'

export function createCurrentDaemonRespawnHandler(
  spawner: DaemonSpawner
): (reason: DaemonRespawnReason) => Promise<(() => void) | undefined> {
  // Emit at most one `died_respawn` per live daemon death, only when a replacement launch is admitted.
  let pendingDiedRetirement = false
  return async (reason) => {
    if (isDaemonRestartInFlight()) {
      throw new LocalPtyProviderChangedError()
    }
    const hadLiveHandle = spawner.getHandle() !== null
    if (reason === 'daemon_died' && hadLiveHandle) {
      pendingDiedRetirement = true
    }
    spawner.resetHandle()
    await spawner.ensureRunning(undefined, undefined, undefined, () => {
      if (reason === 'daemon_died') {
        if (pendingDiedRetirement) {
          pendingDiedRetirement = false
          console.warn(daemonDiedRespawnMessage())
          trackDaemonRetired('died_respawn')
        }
        return undefined
      }
      pendingDiedRetirement = false
      // Consumed synchronously before the launcher's first await; cleared immediately if unused.
      attributeNextDaemonReplacement(reason)
      return () => clearAttributedDaemonReplacement(reason)
    })
    return takeDaemonAdoptionLeaseRelease(spawner.getHandle())
  }
}

export function createCurrentDaemonAdapter(
  spawner: DaemonSpawner,
  info: DaemonConnectionInfo,
  runtimeDir: string,
  historyPath: string
): DaemonPtyAdapter {
  return new DaemonPtyAdapter({
    ...info,
    pidPath: getDaemonPidPath(runtimeDir),
    profileScope: runtimeDir,
    runtimeDir,
    packagedAppVersion: spawner.staleDaemonRecycleVersion,
    historyPath,
    respawn: createCurrentDaemonRespawnHandler(spawner)
  })
}
