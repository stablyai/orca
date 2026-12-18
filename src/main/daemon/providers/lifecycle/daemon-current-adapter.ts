import { daemonDiedRespawnMessage } from '../../launch/daemon-exit-record'
import { takeDaemonAdoptionLeaseRelease } from '../../launch/daemon-endpoint-adoption'
import { attributeNextDaemonReplacement } from '../../launch/daemon-out-of-process-launcher'
import {
  getDaemonPidPath,
  type DaemonConnectionInfo,
  type DaemonSpawner
} from '../../launch/daemon-spawner'
import { trackDaemonRetired } from '../../observability/daemon-lifecycle-event'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { isDaemonRestartInFlight, LocalPtyProviderChangedError } from './daemon-restart-state'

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
    respawn: async (reason) => {
      if (isDaemonRestartInFlight()) {
        throw new LocalPtyProviderChangedError()
      }
      if (reason === 'daemon_died') {
        console.warn(daemonDiedRespawnMessage())
        trackDaemonRetired('died_respawn')
      } else {
        // The launcher consumes this attribution before its first await.
        attributeNextDaemonReplacement(reason)
      }
      spawner.resetHandle()
      await spawner.ensureRunning()
      return takeDaemonAdoptionLeaseRelease(spawner.getHandle())
    }
  })
}
