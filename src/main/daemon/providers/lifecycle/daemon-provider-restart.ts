import { setTimeout as delay } from 'node:timers/promises'
import { recoverConfirmedMacPrimaries } from '../../executable-host/macos/macos-retired-primary'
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
import { awaitDaemonValueWithinCallerDeadline } from '../../launch/daemon-request-deadline'
import { countLiveDaemonSessions, type ListSessionsResult } from '../../protocol/daemon-rpc-contract'
import { authenticateDaemonEndpoint } from '../../transport/client/daemon-endpoint-authentication'
import { readWindowsProcessCreationTime } from '../../../windows/windows-process-table'
import { safeCallback } from '../../launch/daemon-cleanup-probes'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../../endpoint/publication/daemon-endpoint-probe'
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

// A legacy refusal says nothing about whether the current daemon survived the same stop.
export function captureWindowsIdleStop() {
  const provider = daemonState.getDaemonProvider()
  const spawner = daemonState.getDaemonSpawner()
  if (!provider || !spawner || provider instanceof DegradedDaemonPtyProvider) {
    return null
  }
  const current = routing.getCurrentDaemonAdapter(provider)
  const proof = current.windowsExitProof
  const start = proof?.start
  if (!proof || !start) {
    return null
  }
  const owner = start.identity
  const stillOwned = () =>
    provider === daemonState.getDaemonProvider() &&
    spawner === daemonState.getDaemonSpawner() &&
    !current.isPermanentlyClosed() &&
    proof.matches(start) &&
    !restartState.isDaemonRestartInFlight() &&
    !isHostStoppingOrShuttingDown()
  const exited = () => lifecycle.hasWatchedDaemonExit(owner) || proof.hasExited(start)
  const client = current.getProviderRelayClient()
  const reconcileBusy = async (deadline: number): Promise<void> => {
    const reconcile = current.captureBusyReconciliation()
    if (!client || !reconcile || Date.now() >= deadline) {
      return
    }
    await client.ensureConnectedWithin(deadline - Date.now())
    if (!stillOwned() || Date.now() >= deadline) {
      return
    }
    const identity = client.getDaemonIdentity()
    const inventory = await client.request<ListSessionsResult>(
      'listSessions',
      undefined,
      deadline - Date.now()
    )
    if (!stillOwned() || Date.now() >= deadline) {
      return
    }
    if (countLiveDaemonSessions(inventory) > 0) {
      reconcile(identity)
      return
    }
    // After the ordered inventory, a fresh hello proves refusal: acceptance closes the listener.
    const hello = await awaitDaemonValueWithinCallerDeadline(
      authenticateDaemonEndpoint(client),
      deadline
    )
    if (
      hello.completed &&
      Date.now() < deadline &&
      hello.value &&
      sameEndpointIdentity(hello.value, owner) &&
      stillOwned() &&
      readWindowsProcessCreationTime(owner.pid) === start.born
    ) {
      reconcile(hello.value)
    }
  }
  return {
    async recover(timeoutMs: number, late?: Promise<boolean>): Promise<boolean> {
      const deadline = Date.now() + timeoutMs
      if (!stillOwned()) {
        return false
      }
      if (current.isIdleRetirementAdmissionClosed() && !exited()) {
        if (late && !current.hasRetiredForIdle() && !current.captureBusyReconciliation()) {
          await awaitDaemonValueWithinCallerDeadline(late, deadline)
        }
        if (!stillOwned()) {
          return false
        }
        await reconcileBusy(deadline).catch(() => undefined)
        if (!stillOwned() || !current.isIdleRetirementAdmissionClosed()) {
          return stillOwned() && !daemonState.isDaemonTerminalAdmissionClosed()
        }
        // The pipe can close before the process exits. Spend only the remaining cancellation budget.
        if (client?.isConnected() && Date.now() < deadline) {
          const closed = Promise.withResolvers<void>()
          const unsubscribe = client.onConnectionClosed(() => closed.resolve())
          try {
            await awaitDaemonValueWithinCallerDeadline(closed.promise, deadline)
          } finally {
            unsubscribe()
          }
        }
        if (stillOwned() && Date.now() < deadline && !exited()) {
          await delay(deadline - Date.now(), undefined, { ref: false })
        }
      }
      if (!stillOwned() || !exited()) {
        return stillOwned() && !daemonState.isDaemonTerminalAdmissionClosed()
      }
      if (
        !endpointIsProvenDead(await probeSocketConnect(spawner.endpoint.socketPath)) ||
        !stillOwned()
      ) {
        return false
      }
      current.settleExitedRetirement()
      lifecycle.noteDaemonIncarnationProvenStopped(spawner, owner)
      const result = await restartDaemon({
        expectedDaemonPid: owner.pid,
        confirmedDaemon: owner,
        endpointMayBeGone: true
      })
      return result.status === 'restarted'
    }
  }
}

async function runRestartDaemon(
  options: restartState.RestartOptions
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
    return { status: failure ?? 'restarted', killedCount: deferredKills }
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
    const idleRecovery = process.platform === 'win32' && targeted && options.endpointMayBeGone
    if (
      idleRecovery &&
      (!confirmedDaemon ||
        !lifecycle.isDaemonIncarnationProvenStopped(currentSpawner, expectedOwner) ||
        !endpointIsProvenDead(await probeSocketConnect(currentSpawner.endpoint.socketPath)))
    ) {
      throw new adoption.DaemonEndpointOwnershipError('Could not verify retired terminal daemon')
    }
    const primaryCleanup = idleRecovery
      ? { cleaned: true, killedCount: 0, killedRelayCount: 0 }
      : await cleanupDaemonForProtocol(runtimeDir, PROTOCOL_VERSION, expectedOwner, {
          isCanceled: isRestartCanceled,
          ownedLaunchNonce: recoveryNonce,
          waitForProcessExit: true,
          ...lifecycle.createRestartCleanupHooks(currentSpawner, expectedOwner, endPrimaryStoppedHost)
        })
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
        relayCleanup.killedCount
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
