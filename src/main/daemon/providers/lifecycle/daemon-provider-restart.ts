import {
  clearElevatedTerminalRestart,
  hasPendingElevatedTerminalRestart
} from '../../../windows/windows-terminal-restart-request'
import { getWindowsAdministratorStatus } from '../../../windows/windows-administrator-status'
import { HOST_LOST_EXIT_CAUSE } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import {
  rebindLocalProviderListeners,
  unbindLocalProviderListeners
} from '../../../ipc/pty/provider/listener-lifecycle'
import { isHostStoppingOrShuttingDown } from '../../../startup/quit/host-shutdown-state'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import {
  assertDaemonEndpointOwner,
  DaemonEndpointOwnershipError,
  cleanupFailedDaemonAdoption,
  releaseDaemonAdoptionLease
} from '../../launch/daemon-endpoint-adoption'
import {
  getDaemonHistoryDir as getHistoryDir,
  getDaemonRuntimeDir as getRuntimeDir
} from '../../launch/daemon-launch-paths'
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
  currentRestartRelay,
  discoverRestartRelay,
  verifyRestartRelay,
  endProviderRelaysOfStoppedHost,
  recoverRetiredJobsForRestart,
  requireFreshDaemonLaunch,
  restartDeferredOrRetryableDaemon
} from './daemon-provider-deferred-restart'
import { adoptRetainedRelay } from '../routing/daemon-legacy-adapters'
import { createCurrentDaemonAdapter } from './daemon-current-adapter'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { isHoldingForNewerProtocolDaemon } from '../routing/daemon-newer-protocol-hold'
import { cleanupDaemonForProtocol } from '../../launch/daemon-protocol-cleanup'
import {
  runCoalescedDaemonRestart,
  type RestartOptions,
  type RestartDaemonResult
} from './daemon-restart-state'
import { clearSeveredDaemon, getSeveredDaemon } from './daemon-host-image-state'
import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'

export async function restartDaemon(options: RestartOptions = {}): Promise<RestartDaemonResult> {
  return runCoalescedDaemonRestart(options, async () => {
    const result = await runRestartDaemon(options)
    if (options.expectedDaemonPid === undefined && result.status === 'restarted') {
      clearElevatedTerminalRestart()
    }
    return result
  })
}

async function runRestartDaemon(options: RestartOptions): Promise<RestartDaemonResult> {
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
  const quarantine = getSeveredDaemon()
  const targeted = options.expectedDaemonPid !== undefined
  const elevated = !targeted && hasPendingElevatedTerminalRestart()
  const initial = getDaemonProvider()
  const initialAdapter = initial && getCurrentDaemonAdapter(initial)
  const pinned =
    initialAdapter?.getDaemonIdentity() ?? initialAdapter?.getLastAuthenticatedDaemonIdentity()
  const knownRelay = targeted ? null : currentRestartRelay()
  if (elevated && (await getWindowsAdministratorStatus()) !== true) {
    throw new Error('Could not verify administrator privileges for terminal restart')
  }
  let deferredKills = 0
  let started = false
  if (!initial) {
    await getInFlightDaemonProviderInit()
    assertActive()
    if (!targeted && !options.confirmedDaemon && canStartDeferredDaemonForManualRestart()) {
      deferredKills = await restartDeferredOrRetryableDaemon(isRestartCanceled)
      started = true
    }
  }
  assertActive()
  const currentSpawner = getDaemonSpawner()
  const currentAdapter = getDaemonProvider()
  if (!currentSpawner || !currentAdapter) {
    if (options.confirmedDaemon) {
      throw new DaemonEndpointOwnershipError('Terminal service unavailable for restart')
    }
    throw new Error('restartDaemon called before initDaemonPtyProvider')
  }

  const currentOnly = getCurrentDaemonAdapter(currentAdapter)
  // Refresh a disconnected adapter for the next confirmation, never for an already approved stop.
  if (!targeted && !options.confirmedDaemon && !currentOnly.getDaemonIdentity()) {
    await currentOnly.establishLifecycleLease().catch(() => {})
    assertActive()
  }
  const connected = currentOnly.getDaemonIdentity()
  const expectedOwner = options.confirmedDaemon ?? pinned ?? connected
  if (
    !expectedOwner ||
    (initial && initial !== currentAdapter) ||
    (pinned && !sameEndpointIdentity(expectedOwner, pinned)) ||
    (targeted && options.expectedDaemonPid !== expectedOwner.pid) ||
    (connected && !sameEndpointIdentity(expectedOwner, connected))
  ) {
    throw new DaemonEndpointOwnershipError(
      'Terminal restart found a different daemon than expected'
    )
  }
  const handle = currentSpawner.getHandle()
  const runtimeDir = getRuntimeDir()
  const relay = targeted ? null : (knownRelay ?? (await discoverRestartRelay(runtimeDir)))
  assertActive()
  const adopted = handle?.adopted || handle?.launchNonce !== expectedOwner.launchNonce
  if (
    !targeted &&
    !options.confirmedDaemon &&
    (handle?.inheritedSessions || (!elevated && (adopted || relay)))
  ) {
    return {
      status: 'confirmation-required',
      killedCount: deferredKills,
      adopted: expectedOwner,
      adoptedRelay: relay?.identity
    }
  }
  if (options.confirmedRelay || relay) {
    await verifyRestartRelay(runtimeDir, relay, options.confirmedRelay)
  }
  if (started && !adopted) {
    await cleanupCurrentProtocolRelayDaemon(runtimeDir, isRestartCanceled, null)
    assertActive()
    return { status: 'restarted', killedCount: deferredKills }
  }
  if (!targeted && !started) {
    // A wedged retired service must not prevent restarting the current daemon.
    await recoverRetiredJobsForRestart(runtimeDir)
  }
  if (targeted || options.confirmedDaemon || currentAdapter instanceof DegradedDaemonPtyProvider) {
    await assertDaemonEndpointOwner(
      runtimeDir,
      expectedOwner,
      options.endpointMayBeGone === true || !connected
    )
  }
  assertActive()
  // Manual restart explicitly clears crash-loop containment so the UI can recover a wedged host.
  currentSpawner.resetRespawnWindow()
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
      expectedOwner,
      { isCanceled: isRestartCanceled }
    )
    if (primaryCleanup.cleaned) {
      // A shutdown reply alone does not prove the endpoint retired.
      endCurrentSessions()
      endProviderRelaysOfStoppedHost(primaryRelayHost)
    }
    assertActive()
    // Even if the approved relay changed or failed to stop, restore the primary before reporting it.
    const relayCleanup = targeted
      ? { killedCount: 0, failure: undefined }
      : await cleanupCurrentProtocolRelayDaemon(runtimeDir, isRestartCanceled, relay)

    assertActive()
    currentSpawner.resetHandle()
    const info = await currentSpawner.ensureRunning(undefined, expectedOwner)
    launched = true
    assertActive()
    const launchNonce = requireFreshDaemonLaunch(currentSpawner.getHandle())
    newCurrent = createCurrentDaemonAdapter(currentSpawner, info, runtimeDir, getHistoryDir())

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
    if (!targeted && !relayCleanup.failure && getSeveredDaemon() === quarantine) {
      clearSeveredDaemon()
    }
    return {
      status: relayCleanup.failure ?? 'restarted',
      killedCount: killedCount + (primaryCleanup.killedRelayCount ?? 0) + relayCleanup.killedCount
    }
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
          await currentSpawner.shutdown({ ownedOnly: true }).catch(() => {})
        }
      }
    }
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
