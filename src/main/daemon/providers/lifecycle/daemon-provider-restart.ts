import { daemonDiedRespawnMessage } from '../../launch/daemon-exit-record'
import { HOST_LOST_EXIT_CAUSE } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { getLocalPtyProvider } from '../../../ipc/pty/provider/registry'
import {
  rebindLocalProviderListeners,
  unbindLocalProviderListeners
} from '../../../ipc/pty/provider/listener-lifecycle'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import {
  DaemonEndpointOwnershipError,
  cleanupFailedDaemonAdoption,
  releaseDaemonAdoptionLease,
  takeDaemonAdoptionLeaseRelease
} from '../../launch/daemon-endpoint-adoption'
import {
  getDaemonHistoryDir as getHistoryDir,
  getDaemonRuntimeDir as getRuntimeDir,
  getDaemonRuntimeDirPath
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
  getDaemonProvider,
  getDaemonSpawner,
  getInFlightDaemonProviderInit,
  getProviderRelayHostClient,
  getRetainedRelayClients,
  replaceDaemonProvider,
  startDeferredDaemonForManualRestart
} from './daemon-provider-state'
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
  getDaemonTokenPath,
  type DaemonSpawner
} from '../../launch/daemon-spawner'
import { DaemonClient } from '../../transport/client/daemon-client'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../../endpoint/publication/daemon-endpoint-probe'
import { clearSeveredDaemon } from './daemon-host-image-state'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { recoverRetiredMacDaemonJobs } from '../../executable-host/macos/macos-retired-daemon-recovery'
import {
  relayRuntimeDirFor,
  shutdownLazyRelayClient
} from '../../provider-relay/lazy-relay-daemon-host'
import {
  providerRelayChannel,
  providerRelayChannelBound
} from '../../../provider-relay/provider-relay-channel'

// Restart only the current protocol, preserving legacy adapter instances.
export async function restartDaemon(
  options: {
    expectedDaemonPid?: number
    /** A retired daemon may already have left; only a different live owner aborts. */
    endpointMayBeGone?: boolean
  } = {}
): Promise<RestartDaemonResult> {
  return runCoalescedDaemonRestart(() =>
    runRestartDaemon(options.expectedDaemonPid, options.endpointMayBeGone === true)
  )
}

async function runRestartDaemon(
  expectedDaemonPid?: number,
  endpointMayBeGone = false
): Promise<RestartDaemonResult> {
  if (!getDaemonProvider()) {
    await getInFlightDaemonProviderInit()
  }
  const currentSpawner = getDaemonSpawner()
  const currentAdapter = getDaemonProvider()
  if (!currentSpawner || !currentAdapter) {
    if (expectedDaemonPid === undefined && canStartDeferredDaemonForManualRestart()) {
      return restartDeferredOrRetryableDaemon()
    }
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
  // Manual restart explicitly clears crash-loop containment so the UI can recover a wedged host.
  currentSpawner.resetRespawnWindow()
  const currentOnly = getCurrentDaemonAdapter(currentAdapter)
  // Fan out exits before teardown: daemon shutdown does not deliver session exits to the renderer.
  const fallbackKilledCount =
    currentAdapter instanceof DegradedDaemonPtyProvider
      ? await currentAdapter.shutdownFallbackSessions()
      : 0
  const currentDaemonSessionIds =
    currentAdapter instanceof DegradedDaemonPtyProvider
      ? currentAdapter.getSessionIdsRoutedTo('current-daemon')
      : []
  const killedCount =
    new Set([...currentOnly.getActiveSessionIds(), ...currentDaemonSessionIds]).size +
    fallbackKilledCount
  // The host goes away under its sessions; no stop was asked of them.
  const restartExit = { replacedByRestart: true as const, cause: HOST_LOST_EXIT_CAUSE }
  currentOnly.fanoutSyntheticExits(-1, restartExit)
  if (currentAdapter instanceof DegradedDaemonPtyProvider) {
    currentAdapter.fanoutCurrentDaemonSyntheticExits(-1, restartExit)
  }

  // Unbind only after synthetic exits have reached renderer listeners.
  unbindLocalProviderListeners()

  let info: Awaited<ReturnType<DaemonSpawner['ensureRunning']>>
  let killedRelayCount = 0
  const primaryRelayHost = getProviderRelayHostClient()
  try {
    const primaryCleanup = await cleanupDaemonForProtocol(
      runtimeDir,
      PROTOCOL_VERSION,
      expectedDaemonPid
    )
    killedRelayCount = primaryCleanup.killedRelayCount ?? 0
    if (primaryCleanup.cleaned) {
      endProviderRelaysOfStoppedHost(primaryRelayHost)
    }
    if (expectedDaemonPid === undefined) {
      killedRelayCount += await cleanupCurrentProtocolRelayDaemon(runtimeDir)
    }

    // Reuse the spawner captured by long-lived respawn closures.
    currentSpawner.resetHandle()
    info = await currentSpawner.ensureRunning()
  } catch (error) {
    // The old provider remains authoritative until swap; restore its bindings when relaunch fails.
    rebindLocalProviderListeners()
    throw error
  }

  const newCurrent = new DaemonPtyAdapter({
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
  let newProvider: DaemonProvider = newCurrent
  try {
    // Overlap launcher and adapter leases to prevent a gap during restart adoption.
    await newCurrent.establishLifecycleLease()
    releaseDaemonAdoptionLease(currentSpawner.getHandle())

    newProvider = createRestartedProvider(currentAdapter, newCurrent, runtimeDir)
    if (newProvider instanceof DaemonPtyRouter) {
      await newProvider.discoverLegacySessions()
    }
  } catch (error) {
    let cleanupError: unknown
    try {
      if (newProvider instanceof DaemonPtyRouter) {
        newProvider.disposeRouterOnly()
      }
      await cleanupFailedDaemonAdoption(currentSpawner, newCurrent)
    } catch (caught) {
      cleanupError = caught
    }
    // Adoption failed before swap; restore the old provider's renderer bindings.
    rebindLocalProviderListeners()
    if (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Daemon restart and cleanup both failed')
    }
    throw error
  }

  // Dispose only old subscriptions after adoption; full disposal would kill shared legacy adapters.
  disposeProviderSubscriptionsOnly(currentAdapter)

  replaceDaemonProvider(newProvider)

  rebindLocalProviderListeners()
  clearSeveredDaemon()

  return { killedCount: killedCount + killedRelayCount }
}

function endProviderRelaysOfStoppedHost(client: DaemonClient | null): void {
  if (client && providerRelayChannelBound(client)) {
    providerRelayChannel(client).hostStopped()
  }
}

async function cleanupCurrentProtocolRelayDaemon(runtimeDir: string): Promise<number> {
  const relayClient = await shutdownLazyRelayClient()
  // Stop only the current protocol relay generation so older kept chats survive restart.
  const relayCleanup = await cleanupDaemonForProtocol(
    relayRuntimeDirFor(runtimeDir),
    PROTOCOL_VERSION
  ).catch((error: unknown) => {
    console.warn(
      `[daemon] Provider-relay daemon cleanup failed during restart: ${error instanceof Error ? error.message : String(error)}`
    )
    return null
  })
  if (relayCleanup?.cleaned) {
    endProviderRelaysOfStoppedHost(relayClient)
  }
  return relayCleanup?.killedRelayCount ?? 0
}

async function drainLocalFallbackTerminals(): Promise<number> {
  const local = getLocalPtyProvider()
  if (!(local instanceof LocalPtyProvider)) {
    return 0
  }
  const processes = await local.listProcesses()
  if (processes.length === 0) {
    return 0
  }
  const results = await Promise.allSettled(
    processes.map((proc) => local.shutdown(proc.id, { immediate: true }))
  )
  const failed = results.filter((result) => result.status === 'rejected')
  if (failed.length > 0) {
    console.warn(
      `[daemon] ${failed.length} local fallback PTY session(s) failed to shut down during daemon restart; continuing restart`
    )
  }
  return processes.length
}

async function restartDeferredOrRetryableDaemon(): Promise<RestartDaemonResult> {
  const runtimeDir = getDaemonRuntimeDirPath()
  const fallbackKilledCount = await drainLocalFallbackTerminals()
  await recoverRetiredMacDaemonJobs(runtimeDir).catch((error: unknown) => {
    console.warn(
      `[daemon] Retired macOS terminal service recovery failed: ${error instanceof Error ? error.message : String(error)}`
    )
  })
  const killedRelayCount = await cleanupCurrentProtocolRelayDaemon(runtimeDir)
  const provider = await startDeferredDaemonForManualRestart()
  if (!provider) {
    throw new Error('Failed to start terminal daemon')
  }
  return { killedCount: fallbackKilledCount + killedRelayCount }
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
