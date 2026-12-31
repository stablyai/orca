import {
  recoverConfirmedMacPrimaries,
  withoutEndedKeptMacPrimaries
} from '../../executable-host/macos/macos-retired-primary'
import { getWindowsAdministratorStatus } from '../../../windows/windows-administrator-status'
import * as localProviderListeners from '../../../providers/pty/local-provider-listeners'
import { isHostStoppingOrShuttingDown } from '../../../host/host-shutdown-state'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import * as adoption from '../../launch/daemon-endpoint-adoption'
import * as launchPaths from '../../launch/daemon-launch-paths'
import * as routing from './daemon-provider-routing'
import * as daemonState from './daemon-provider-state'
import * as deferred from './daemon-provider-deferred-restart'
import * as lifecycle from './daemon-current-adapter'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { safeCallback } from '../../launch/daemon-cleanup-probes'
import { cleanupDaemonForProtocol } from '../../launch/daemon-protocol-cleanup'
import * as restartState from './daemon-restart-state'
import * as restartTeardown from './daemon-restart-teardown'
export const createRestartedProvider = restartTeardown.createRestartedProvider
import * as hostImage from './daemon-host-image-state'
import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'

export const restartDaemon = (
  options: restartState.RestartOptions = {}
): Promise<restartState.RestartDaemonResult> =>
  restartState.runCoalescedDaemonRestart(options, () => runRestartDaemon(options))

async function runRestartDaemon(
  requested: restartState.RestartOptions
): Promise<restartState.RestartDaemonResult> {
  const startLifecycleEpoch = daemonState.getDaemonLifecycleEpoch()
  const startShutdownSeq = daemonState.getFullDaemonShutdownSeq()
  const isRestartCanceled = (): boolean =>
    daemonState.getDaemonLifecycleEpoch() !== startLifecycleEpoch ||
    daemonState.getFullDaemonShutdownSeq() !== startShutdownSeq ||
    isHostStoppingOrShuttingDown()
  const assertActive = (): void => {
    if (isRestartCanceled()) {
      throw new Error('Daemon restart canceled during shutdown')
    }
  }
  const options = {
    ...requested,
    confirmedRetired:
      requested.confirmedRetired && (await withoutEndedKeptMacPrimaries(requested.confirmedRetired))
  }
  if (options.relayOnly) {
    return deferred.retryRelayRestart(
      launchPaths.getDaemonRuntimeDirPath(),
      options.confirmedRelay,
      isRestartCanceled
    )
  }
  const quarantine = hostImage.getSeveredDaemon()
  const targeted = options.expectedDaemonPid !== undefined
  const elevated = !targeted && options.elevated === true
  const initial = daemonState.getDaemonProvider()
  const initialAdapter = initial && routing.getCurrentDaemonAdapter(initial)
  const pinned =
    initialAdapter?.getLatestObservedDaemonIdentity?.() ??
    initialAdapter?.getDaemonIdentity() ??
    initialAdapter?.getLastAuthenticatedDaemonIdentity()
  const knownRelay = targeted ? null : deferred.currentRestartRelay()
  if (elevated && (await getWindowsAdministratorStatus()) !== true) {
    throw new Error('Could not verify administrator privileges for terminal restart')
  }
  const preparation = await deferred.prepareDaemonRestart(!!initial, options, isRestartCanceled)
  assertActive()
  if ('status' in preparation) {
    return preparation
  }
  const { started, deferredKills, retired } = preparation
  let { preserved } = preparation
  const currentSpawner = daemonState.getDaemonSpawner()
  const currentAdapter = daemonState.getDaemonProvider()
  if (!currentSpawner || !currentAdapter) {
    throw options.confirmedDaemon
      ? new adoption.DaemonEndpointOwnershipError('Terminal service unavailable for restart')
      : new Error('restartDaemon called before initDaemonPtyProvider')
  }
  const currentOnly = routing.getCurrentDaemonAdapter(currentAdapter)
  const confirmedDaemon = deferred.confirmedDaemonLeftToReplace(options, started, currentOnly)
  // Refresh a disconnected adapter for the next confirmation, never for an already approved stop.
  if (!targeted && !confirmedDaemon && !currentOnly.getDaemonIdentity()) {
    try {
      await restartTeardown.connectRestartTarget(currentSpawner, currentAdapter, isRestartCanceled)
    } catch (error) {
      assertActive()
      const adopted = elevated
        ? null
        : await deferred.findUnansweringDaemon(launchPaths.getDaemonRuntimeDirPath())
      if (!adopted) {
        throw error
      }
      return { status: 'confirmation-required', killedCount: deferredKills, adopted, retired }
    }
    assertActive()
  }
  const connected = currentOnly.getDaemonIdentity()
  const expectedOwner = confirmedDaemon ?? pinned ?? connected
  if (
    !expectedOwner ||
    (initial && initial !== currentAdapter) ||
    (pinned && !sameEndpointIdentity(expectedOwner, pinned)) ||
    (targeted && options.expectedDaemonPid !== expectedOwner.pid) ||
    (connected && !sameEndpointIdentity(expectedOwner, connected))
  ) {
    throw new adoption.DaemonEndpointOwnershipError(
      'Terminal restart found a different daemon than expected'
    )
  }
  const handle = currentSpawner.getHandle()
  const runtimeDir = launchPaths.getDaemonRuntimeDir()
  const { relay, incomplete } =
    targeted || knownRelay
      ? { relay: knownRelay, incomplete: false }
      : await deferred.discoverRestartRelay(runtimeDir)
  assertActive()
  const adopted = handle?.adopted || handle?.launchNonce !== expectedOwner.launchNonce
  if (
    !targeted &&
    !confirmedDaemon &&
    (handle?.inheritedSessions ||
      relay ||
      (retired && !options.confirmedRetired) ||
      (!elevated && adopted))
  ) {
    return {
      status: 'confirmation-required',
      killedCount: deferredKills,
      adopted: expectedOwner,
      retired,
      adoptedRelay: relay?.identity
    }
  }
  const relayVerified =
    (!options.confirmedRelay && !relay) ||
    (await deferred.verifyRestartRelay(runtimeDir, relay, options.confirmedRelay))
  const cleanupRelay = () =>
    incomplete || !relayVerified
      ? Promise.resolve({ killedCount: 0, failure: 'partial' as const })
      : deferred.cleanupCurrentProtocolRelayDaemon(runtimeDir, isRestartCanceled, relay)
  if (started && !adopted) {
    const { failure } = await cleanupRelay()
    assertActive()
    return { status: failure ?? 'restarted', killedCount: deferredKills, preserved }
  }
  const sharedPrimary = adopted || handle?.inheritedSessions
  const recoveryNonce =
    !targeted && !elevated && (!sharedPrimary || confirmedDaemon)
      ? (confirmedDaemon ?? pinned)?.launchNonce
      : undefined
  // Cleanup can perform the only hello for our own launch unless other sessions must stop first.
  if (
    targeted ||
    (confirmedDaemon && (sharedPrimary || !recoveryNonce || options.confirmedRetired)) ||
    currentAdapter instanceof DegradedDaemonPtyProvider
  ) {
    await deferred.verifyRestartPrimary(
      runtimeDir,
      expectedOwner,
      options.endpointMayBeGone === true || !connected,
      recoveryNonce,
      (owner) => lifecycle.noteDaemonUnprovenLiveOwner(currentSpawner, owner)
    )
  }
  assertActive()
  const confirmed = !started && options.confirmedRetired
  const recovery = confirmed
    ? await recoverConfirmedMacPrimaries(runtimeDir, confirmed, isRestartCanceled, expectedOwner)
    : undefined
  preserved ??= recovery?.preserved
  assertActive()
  // Check for a concurrent fresh owner before resetting throttle state.
  await restartState.assertRestartSpawnerOwner(currentSpawner, expectedOwner, handle, assertActive)
  // Manual restart explicitly clears crash-loop containment so the UI can recover a wedged host.
  currentSpawner.resetRespawnWindow()
  const isDegraded = currentAdapter instanceof DegradedDaemonPtyProvider
  const currentDaemonSessionIds = isDegraded
    ? currentAdapter.getSessionIdsRoutedTo('current-daemon')
    : []
  const killedCount =
    new Set([...currentOnly.getActiveSessionIds(), ...currentDaemonSessionIds]).size + deferredKills
  let notified = false
  const primaryRelayHost = daemonState.getProviderRelayHostClient()
  const noteStopped = (): void =>
    safeCallback(() =>
      lifecycle.noteDaemonIncarnationStoppedByRestart(currentSpawner, expectedOwner)
    )
  const endPrimaryStoppedHost = (): void => {
    if (notified) {
      return
    }
    notified = true
    safeCallback(() => lifecycle.noteDaemonIncarnationProvenStopped(currentSpawner, expectedOwner))
    noteStopped()
    restartTeardown.teardownRestartTargetIfStillOwned({
      expectedOwner,
      currentOnly,
      currentAdapter,
      primaryRelayHost,
      endRelays: deferred.endProviderRelaysOfStoppedHost
    })
  }

  let launched = false
  let newCurrent: DaemonPtyAdapter | undefined
  let newProvider: routing.DaemonProvider | undefined
  let committed = false
  try {
    assertActive()
    const primaryCleanup = await cleanupDaemonForProtocol(
      runtimeDir,
      PROTOCOL_VERSION,
      expectedOwner,
      {
        isCanceled: isRestartCanceled,
        ownedLaunchNonce: recoveryNonce,
        waitForProcessExit: true,
        ...lifecycle.createRestartCleanupHooks(currentSpawner, expectedOwner, endPrimaryStoppedHost)
      }
    )
    if (primaryCleanup.cleaned) {
      endPrimaryStoppedHost()
    }
    assertActive()
    if (!targeted) {
      await deferred.recoverRetiredJobsForRestart(runtimeDir, expectedOwner, isRestartCanceled)
      assertActive()
      await recovery?.releaseStandby?.()
      assertActive()
    }
    // Even if the approved relay changed or failed to stop, restore the primary before reporting it.
    const relayCleanup = targeted ? { killedCount: 0, failure: undefined } : await cleanupRelay()

    assertActive()
    await restartState.assertRestartSpawnerOwner(
      currentSpawner,
      expectedOwner,
      handle,
      assertActive
    )
    const knownOwner = lifecycle.getKnownGuardOwner(currentSpawner, expectedOwner)
    options.onBeforeDaemonStart?.()
    currentSpawner.resetHandle()
    const info = await currentSpawner.ensureRunning(undefined, expectedOwner, isRestartCanceled, {
      restartOwnerStopped: primaryCleanup.cleaned,
      knownOwner,
      getKnownOwner: () => lifecycle.getKnownGuardOwner(currentSpawner, expectedOwner),
      onIncumbentReplaced: restartTeardown.createRestartIncumbentReplacedHandler({
        expectedOwner,
        retireIncarnation: (id, opts) =>
          lifecycle.noteDaemonIncarnationRetiredByRestart(currentSpawner, id, opts),
        markProvenStopped: (id) => lifecycle.noteDaemonIncarnationProvenStopped(currentSpawner, id),
        onUnprovenLiveOwner: (id) => lifecycle.noteDaemonUnprovenLiveOwner(currentSpawner, id),
        onExpectedStopped: endPrimaryStoppedHost
      })
    })
    launched = true
    assertActive()
    const launchNonce = deferred.requireFreshDaemonLaunch(currentSpawner.getHandle())
    newCurrent = lifecycle.createCurrentDaemonAdapter(
      currentSpawner,
      info,
      runtimeDir,
      launchPaths.getDaemonHistoryDir()
    )

    // Overlap launcher and adapter leases to prevent a gap during restart adoption.
    lifecycle.noteDaemonIncarnationLeasedAtInit(
      currentSpawner,
      currentSpawner.getHandle()?.observedIdentity
    )
    await newCurrent.establishLifecycleLease()
    adoption.releaseDaemonAdoptionLease(currentSpawner.getHandle())
    assertActive()
    newProvider = restartTeardown.createRestartedProvider(currentAdapter, newCurrent, runtimeDir)
    if (newProvider instanceof DaemonPtyRouter) {
      await newProvider.discoverLegacySessions()
    }
    await newCurrent.assertRestartHealth(launchNonce)
    assertActive()
    // Local terminals end only once the new daemon can take over.
    const fallbackKilledCount = isDegraded
      ? await currentAdapter.shutdownFallbackSessions(isRestartCanceled)
      : 0
    assertActive()
    // Keep the original provider and its listeners intact through every vetoable await.
    endPrimaryStoppedHost()
    localProviderListeners.unbindLocalProviderListeners()
    routing.disposeProviderSubscriptionsOnly(currentAdapter)
    currentOnly.retireForRestart()
    daemonState.replaceDaemonProvider(newProvider)
    committed = true
    lifecycle.reconcilePendingDeathsOnRestartCommit(currentSpawner, expectedOwner)
    localProviderListeners.rebindLocalProviderListeners()
    if (!targeted && hostImage.getSeveredDaemon() === quarantine) {
      hostImage.clearSeveredDaemon()
    }
    return {
      status: relayCleanup.failure ?? 'restarted',
      killedCount:
        killedCount +
        fallbackKilledCount +
        (primaryCleanup.killedRelayCount ?? 0) +
        relayCleanup.killedCount,
      preserved
    }
  } finally {
    if (!committed) {
      // Clear unacked shutdown tracking if the target survived; otherwise recheck exact target exit and teardown.
      const targetWatchedExited = lifecycle.hasWatchedDaemonExit(expectedOwner)
      if (!notified && !targetWatchedExited) {
        lifecycle.clearUnackedPendingRestartStop(currentSpawner, expectedOwner)
      }
      noteStopped()
      if (targetWatchedExited) {
        endPrimaryStoppedHost()
      }
      try {
        if (newProvider instanceof DaemonPtyRouter) {
          newProvider.disposeRouterOnly()
        }
        if (newCurrent) {
          await adoption.cleanupFailedDaemonAdoption(currentSpawner, newCurrent)
        } else if (launched) {
          adoption.releaseDaemonAdoptionLease(currentSpawner.getHandle())
        }
      } finally {
        if (daemonState.getFullDaemonShutdownSeq() !== startShutdownSeq) {
          await currentSpawner.shutdown({ ownedOnly: true }).catch(() => {})
        }
      }
    }
  }
}
