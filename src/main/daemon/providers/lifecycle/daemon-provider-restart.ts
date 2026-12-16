import {
  clearElevatedTerminalRestart,
  hasPendingElevatedTerminalRestart
} from '../../../windows/windows-terminal-restart-request'
import { getWindowsAdministratorStatus } from '../../../windows/windows-administrator-status'
import { daemonDiedRespawnMessage } from '../../launch/daemon-exit-record'
import { HOST_LOST_EXIT_CAUSE } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import {
  rebindLocalProviderListeners,
  unbindLocalProviderListeners
} from '../../../ipc/pty/provider/listener-lifecycle'
import { isHostStoppingOrShuttingDown } from '../../../startup/quit/host-shutdown-state'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import {
  DaemonEndpointOwnershipError,
  cleanupFailedDaemonAdoption,
  releaseDaemonAdoptionLease,
  takeDaemonAdoptionLeaseRelease
} from '../../launch/daemon-endpoint-adoption'
import {
  getDaemonHistoryDir as getHistoryDir,
  getDaemonRuntimeDir as getRuntimeDir
} from '../../launch/daemon-launch-paths'
import { trackDaemonRetired } from '../../observability/daemon-lifecycle-event'
import { attributeNextDaemonReplacement } from '../../launch/daemon-out-of-process-launcher'
import {
  disposeProviderSubscriptionsOnly,
  getCurrentDaemonAdapter,
  getLegacyDaemonAdapters,
  type DaemonProvider
} from './daemon-provider-routing'
import {
  canStartDeferredDaemonForManualRestart,
  getDaemonLifecycleEpoch,
  getDaemonProvider,
  getDaemonSpawner,
  getFullDaemonShutdownSeq,
  getInFlightDaemonProviderInit,
  getProviderRelayHostClient,
  getRetainedRelayClients,
  replaceDaemonProvider
} from './daemon-provider-state'
import {
  cleanupCurrentProtocolRelayDaemon,
  endProviderRelaysOfStoppedHost,
  requireFreshDaemonLaunch,
  restartDeferredOrRetryableDaemon
} from './daemon-provider-deferred-restart'
import { adoptRetainedRelay } from '../routing/daemon-legacy-adapters'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonRespawnReason } from '../adapter/daemon-pty-adapter-options'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { isHoldingForNewerProtocolDaemon } from '../routing/daemon-newer-protocol-hold'
import { cleanupDaemonForProtocol } from '../../launch/daemon-protocol-cleanup'
import {
  isDaemonRestartInFlight,
  runCoalescedDaemonRestart,
  type RestartDaemonResult
} from './daemon-restart-state'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../launch/daemon-spawner'
import { DaemonClient } from '../../transport/client/daemon-client'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../../endpoint/publication/daemon-endpoint-probe'
import { clearSeveredDaemon } from './daemon-host-image-state'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { recoverRetiredMacDaemonJobs } from '../../executable-host/macos/macos-retired-daemon-recovery'

// Restart only the current protocol, preserving legacy adapter instances.
export async function restartDaemon(
  options: {
    expectedDaemonPid?: number
    /** A retired daemon may already have left; only a different live owner aborts. */
    endpointMayBeGone?: boolean
  } = {}
): Promise<RestartDaemonResult> {
  return runCoalescedDaemonRestart(async () => {
    const result = await runRestartDaemon(
      options.expectedDaemonPid,
      options.endpointMayBeGone === true
    )
    if (options.expectedDaemonPid === undefined) {
      clearElevatedTerminalRestart()
    }
    return result
  })
}

async function runRestartDaemon(
  expectedDaemonPid?: number,
  endpointMayBeGone = false
): Promise<RestartDaemonResult> {
  const startLifecycleEpoch = getDaemonLifecycleEpoch()
  const startShutdownSeq = getFullDaemonShutdownSeq()
  const isRestartCanceled = (): boolean =>
    getDaemonLifecycleEpoch() !== startLifecycleEpoch ||
    getFullDaemonShutdownSeq() !== startShutdownSeq ||
    isHostStoppingOrShuttingDown()
  const assertActive = (): void => {
    if (isRestartCanceled()) {
      throw new Error('Daemon restart canceled during shutdown')
    }
  }
  if (
    expectedDaemonPid === undefined &&
    hasPendingElevatedTerminalRestart() &&
    (await getWindowsAdministratorStatus()) !== true
  ) {
    throw new Error('Could not verify administrator privileges for terminal restart')
  }
  if (!getDaemonProvider()) {
    await getInFlightDaemonProviderInit()
  }
  assertActive()
  let deferredKills = 0
  if (
    !getDaemonProvider() &&
    expectedDaemonPid === undefined &&
    canStartDeferredDaemonForManualRestart()
  ) {
    const result = await restartDeferredOrRetryableDaemon(isRestartCanceled)
    if (!result.restartAdopted) {
      return result
    }
    deferredKills = result.killedCount
  }
  const currentSpawner = getDaemonSpawner()
  const currentAdapter = getDaemonProvider()
  if (!currentSpawner || !currentAdapter) {
    throw new Error('restartDaemon called before initDaemonPtyProvider')
  }

  const runtimeDir = getRuntimeDir()
  if (expectedDaemonPid === undefined) {
    // A wedged retired service must not prevent restarting the current daemon.
    await recoverRetiredMacDaemonJobs(runtimeDir).catch((error: unknown) => {
      console.warn(
        `[daemon] Retired macOS terminal service recovery failed: ${error instanceof Error ? error.message : String(error)}`
      )
    })
  }
  if (expectedDaemonPid !== undefined) {
    // Verify the target before teardown so a replacement daemon's terminals survive.
    await assertDaemonEndpointOwner(runtimeDir, expectedDaemonPid, endpointMayBeGone)
  }
  assertActive()
  // Manual restart explicitly clears crash-loop containment so the UI can recover a wedged host.
  currentSpawner.resetRespawnWindow()
  const currentOnly = getCurrentDaemonAdapter(currentAdapter)
  const fallbackKilledCount =
    currentAdapter instanceof DegradedDaemonPtyProvider
      ? await currentAdapter.shutdownFallbackSessions(isRestartCanceled)
      : 0
  assertActive()
  const currentDaemonSessionIds =
    currentAdapter instanceof DegradedDaemonPtyProvider
      ? currentAdapter.getSessionIdsRoutedTo('current-daemon')
      : []
  const killedCount =
    new Set([...currentOnly.getActiveSessionIds(), ...currentDaemonSessionIds]).size +
    fallbackKilledCount +
    deferredKills
  let notified = false
  const endCurrentSessions = (): void => {
    if (notified) {
      return
    }
    notified = true
    const restartExit = { replacedByRestart: true as const, cause: HOST_LOST_EXIT_CAUSE }
    currentOnly.fanoutSyntheticExits(-1, restartExit)
    if (currentAdapter instanceof DegradedDaemonPtyProvider) {
      currentAdapter.fanoutCurrentDaemonSyntheticExits(-1, restartExit)
    }
  }

  let launched = false
  let newCurrent: DaemonPtyAdapter | undefined
  let newProvider: DaemonProvider | undefined
  let committed = false
  try {
    const primaryRelayHost = getProviderRelayHostClient()
    assertActive()
    const primaryCleanup = await cleanupDaemonForProtocol(
      runtimeDir,
      PROTOCOL_VERSION,
      expectedDaemonPid,
      { isCanceled: isRestartCanceled }
    )
    let killedRelayCount = primaryCleanup.killedRelayCount ?? 0
    if (primaryCleanup.cleaned) {
      // A shutdown reply alone does not prove the endpoint retired.
      endCurrentSessions()
      endProviderRelaysOfStoppedHost(primaryRelayHost)
    }
    assertActive()
    if (expectedDaemonPid === undefined) {
      killedRelayCount += await cleanupCurrentProtocolRelayDaemon(runtimeDir, isRestartCanceled)
    }

    assertActive()
    currentSpawner.resetHandle()
    const info = await currentSpawner.ensureRunning()
    launched = true
    assertActive()
    const launchNonce = requireFreshDaemonLaunch(currentSpawner.getHandle())
    newCurrent = new DaemonPtyAdapter({
      socketPath: info.socketPath,
      tokenPath: info.tokenPath,
      pidPath: getDaemonPidPath(runtimeDir),
      profileScope: runtimeDir,
      runtimeDir,
      packagedAppVersion: currentSpawner.staleDaemonRecycleVersion,
      historyPath: getHistoryDir(),
      respawn: async (reason: DaemonRespawnReason) => {
        // A wedged daemon can look dead here; launch reports the proven replacement cause after recovery.
        if (reason === 'daemon_died') {
          console.warn(daemonDiedRespawnMessage())
          // Synthetic exits during manual restart must not enter the crash bucket.
          if (!isDaemonRestartInFlight()) {
            trackDaemonRetired('died_respawn')
          }
        } else {
          // Must reach the launcher below without an await in between; see the consume site.
          attributeNextDaemonReplacement(reason)
        }
        currentSpawner.resetHandle()
        await currentSpawner.ensureRunning()
        return takeDaemonAdoptionLeaseRelease(currentSpawner.getHandle())
      }
    })

    // Overlap launcher and adapter leases to prevent a gap during restart adoption.
    await newCurrent.establishLifecycleLease()
    releaseDaemonAdoptionLease(currentSpawner.getHandle())
    assertActive()
    newProvider = createRestartedProvider(currentAdapter, newCurrent, runtimeDir)
    if (newProvider instanceof DaemonPtyRouter) {
      await newProvider.discoverLegacySessions()
    }
    await newCurrent.assertRestartHealth(launchNonce)
    assertActive()
    // Keep the original provider and its listeners intact through every vetoable await.
    endCurrentSessions()
    unbindLocalProviderListeners()
    disposeProviderSubscriptionsOnly(currentAdapter)
    currentOnly.retireForRestart()
    replaceDaemonProvider(newProvider)
    committed = true
    rebindLocalProviderListeners()
    clearSeveredDaemon()
    return { killedCount: killedCount + killedRelayCount }
  } finally {
    if (!committed) {
      try {
        if (newProvider instanceof DaemonPtyRouter) {
          newProvider.disposeRouterOnly()
        }
        if (newCurrent) {
          await cleanupFailedDaemonAdoption(currentSpawner, newCurrent)
        } else if (launched) {
          releaseDaemonAdoptionLease(currentSpawner.getHandle())
        }
      } finally {
        if (getFullDaemonShutdownSeq() !== startShutdownSeq) {
          await currentSpawner.shutdown().catch(() => {})
        }
      }
    }
  }
}

async function assertDaemonEndpointOwner(
  runtimeDir: string,
  expectedPid: number,
  endpointMayBeGone: boolean
): Promise<void> {
  const socketPath = getDaemonSocketPath(runtimeDir, PROTOCOL_VERSION)
  // Only a proven-dead endpoint skips the check; a timeout or EPERM proves nothing.
  if (endpointMayBeGone && endpointIsProvenDead(await probeSocketConnect(socketPath))) {
    return
  }
  const client = new DaemonClient({
    socketPath,
    tokenPath: getDaemonTokenPath(runtimeDir, PROTOCOL_VERSION)
  })
  try {
    await client.ensureConnected()
    if (client.getDaemonIdentity()?.pid !== expectedPid) {
      throw new DaemonEndpointOwnershipError(
        'Daemon restart aborted: the endpoint is owned by a different daemon than expected'
      )
    }
  } finally {
    client.disconnect()
  }
}

export function createRestartedProvider(
  currentAdapter: DaemonProvider,
  newCurrent: DaemonPtyAdapter,
  runtimeDir: string
): DaemonPtyAdapter | DaemonPtyRouter {
  // Preserve legacy adapter instances and newer-protocol holds on the new router.
  const legacyAdapters = getLegacyDaemonAdapters(currentAdapter).filter(
    (legacy) => !legacy.hasRetiredForIdle()
  )
  return legacyAdapters.length > 0 || isHoldingForNewerProtocolDaemon()
    ? new DaemonPtyRouter({
        current: newCurrent,
        legacy: legacyAdapters,
        onLegacyRetainedForChats: (adapter) =>
          adoptRetainedRelay(runtimeDir, getRetainedRelayClients(), adapter)
      })
    : newCurrent
}
