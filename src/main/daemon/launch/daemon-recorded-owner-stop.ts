import type { DaemonPidOwner } from '../endpoint/identity/daemon-endpoint-incarnation'
import { safeCallback } from './daemon-cleanup-probes'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import type { CleanupDaemonForProtocolOptions } from './daemon-spawner-types'
import { killStaleDaemon } from './daemon-stale-kill'

type RecordedDaemon = {
  runtimeDir: string
  socketPath: string
  tokenPath: string
  protocolVersion: number
  /** The PID record read before the endpoint was first probed. */
  recordedOwner: DaemonPidOwner | null
  requiredLaunchNonce: string | undefined
}

/** Stops a wedged or older daemon by its PID record; resolves whether it is gone. */
export async function stopRecordedDaemon(
  daemon: RecordedDaemon,
  isTargetKnownExited: () => boolean,
  killedRelayCount: number,
  options: CleanupDaemonForProtocolOptions | undefined
): Promise<boolean> {
  const { runtimeDir, socketPath, tokenPath, protocolVersion } = daemon
  let ownerAbsent = false
  const outcome = await killStaleDaemon(runtimeDir, socketPath, tokenPath, protocolVersion, {
    isCanceled: options?.isCanceled,
    expectedOwner: daemon.recordedOwner,
    requiredLaunchNonce: daemon.requiredLaunchNonce,
    onOwnerConfirmedAbsent: () => {
      ownerAbsent = true
    }
  })
  if (outcome.killed) {
    safeCallback(options?.onShutdownAccepted)
  }
  const stopped = outcome.killed || ownerAbsent || isTargetKnownExited()
  if (stopped) {
    safeCallback(() => options?.onTargetStopped?.({ killedRelayCount }))
  }
  if (outcome.observedLiveOwner) {
    safeCallback(() => options?.onLiveOwnerObserved?.(outcome.observedLiveOwner!))
  }
  if (outcome.liveOwnerSurvived) {
    // A surviving owner prevents a replacement from publishing; do not report successful cleanup.
    throw new DaemonEndpointOwnershipError(
      'Daemon cleanup aborted: the existing daemon could not be confirmed stopped'
    )
  }
  return stopped
}
