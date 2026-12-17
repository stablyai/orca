import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import { takeDaemonAdoptionLeaseRelease } from '../../launch/daemon-endpoint-adoption'
import { daemonDiedRespawnMessage } from '../../launch/daemon-exit-record'
import { DaemonCrashLoopError } from '../../launch/daemon-respawn-throttle'
import {
  getDaemonPidPath,
  type DaemonConnectionInfo,
  type DaemonSpawner
} from '../../launch/daemon-spawner'
import { trackDaemonRetired } from '../../observability/daemon-lifecycle-event'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonRespawnReason } from '../adapter/daemon-pty-adapter-options'
import { isDaemonRestartInFlight, LocalPtyProviderChangedError } from './daemon-restart-state'

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

export function createCurrentDaemonRespawnHandler(
  spawner: DaemonSpawner,
  getLastAuthenticatedIdentity?: () => DaemonEndpointIdentity | null
): (reason: DaemonRespawnReason) => Promise<(() => void) | undefined> {
  // Track the dead incarnation across retries so each live daemon death emits at most one
  // `died_respawn` event, never on crash-loop polls, host-shutdown aborts, or same-survivor re-adoption.
  let pendingDiedRetirement = false
  let pendingDiedKey: string | null = null
  let pendingDiedNonce: string | null = null
  let pendingDiedPid: number | null = null
  let lastReportedDeadKey: string | null = null

  const clearPendingDeath = (): void => {
    pendingDiedRetirement = false
    pendingDiedKey = null
    pendingDiedNonce = null
    pendingDiedPid = null
  }

  const emitPendingDeath = (): void => {
    if (!pendingDiedRetirement) {
      return
    }
    if (pendingDiedKey !== null) {
      lastReportedDeadKey = pendingDiedKey
    }
    const deadPid = pendingDiedPid
    clearPendingDeath()
    console.warn(daemonDiedRespawnMessage(undefined, deadPid))
    trackDaemonRetired('died_respawn')
  }

  return async (reason) => {
    if (isDaemonRestartInFlight()) {
      throw new LocalPtyProviderChangedError()
    }
    if (reason !== 'daemon_died') {
      // Preserve the live handle if throttled so a subsequent death is still observed.
      await spawner.ensureRunning(undefined, undefined, undefined, {
        clearHandleOnAdmit: true,
        replaceReason: reason
      })
      clearPendingDeath()
      return takeDaemonAdoptionLeaseRelease(spawner.getHandle())
    }

    const handleBefore = spawner.getHandle()
    const authIdentity = getLastAuthenticatedIdentity?.() ?? null
    const liveNonceBefore = handleBefore?.launchNonce || authIdentity?.launchNonce || null
    const deadKeyBefore =
      liveNonceBefore !== null
        ? `nonce:${liveNonceBefore}`
        : authIdentity !== null
          ? `pid:${authIdentity.pid}:${authIdentity.startedAtMs}`
          : null
    const matchedAuthPid =
      authIdentity &&
      (liveNonceBefore === null ||
        !authIdentity.launchNonce ||
        authIdentity.launchNonce === liveNonceBefore)
        ? authIdentity.pid
        : null
    const hadLiveDaemon = handleBefore !== null || authIdentity !== null
    if (hadLiveDaemon && (deadKeyBefore === null || deadKeyBefore !== lastReportedDeadKey)) {
      pendingDiedRetirement = true
      pendingDiedKey = deadKeyBefore
      pendingDiedNonce = liveNonceBefore
      pendingDiedPid = matchedAuthPid
    }
    spawner.resetHandle()

    try {
      await spawner.ensureRunning()
    } catch (error) {
      if (
        !(error instanceof DaemonCrashLoopError) &&
        !isHostShuttingDown() &&
        !isAbortError(error)
      ) {
        emitPendingDeath()
      }
      throw error
    }

    const nextHandle = spawner.getHandle()
    const readoptedSameSurvivor =
      nextHandle?.adopted === true &&
      pendingDiedNonce !== null &&
      nextHandle.launchNonce === pendingDiedNonce
    if (readoptedSameSurvivor) {
      clearPendingDeath()
    } else {
      emitPendingDeath()
    }
    return takeDaemonAdoptionLeaseRelease(nextHandle)
  }
}

export function createCurrentDaemonAdapter(
  spawner: DaemonSpawner,
  info: DaemonConnectionInfo,
  runtimeDir: string,
  historyPath: string
): DaemonPtyAdapter {
  let adapter: DaemonPtyAdapter | null = null
  const respawn = createCurrentDaemonRespawnHandler(
    spawner,
    () => adapter?.getLastAuthenticatedDaemonIdentity() ?? null
  )
  adapter = new DaemonPtyAdapter({
    ...info,
    pidPath: getDaemonPidPath(runtimeDir),
    profileScope: runtimeDir,
    runtimeDir,
    packagedAppVersion: spawner.staleDaemonRecycleVersion,
    historyPath,
    respawn
  })
  return adapter
}
