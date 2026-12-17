import {
  getHostDaemonLaunchSignal,
  isHostStoppingOrShuttingDown,
  pendingHostQuitVeto,
  pendingHostUninstallValidation
} from '../../../startup/quit/host-shutdown-state'
import type { DaemonPidOwner } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { takeDaemonAdoptionLeaseRelease } from '../../launch/daemon-endpoint-adoption'
import { hasAbnormalDaemonExit } from '../../launch/daemon-exit-record'
import { DaemonCrashLoopError } from '../../launch/daemon-respawn-throttle'
import {
  getDaemonPidPath,
  type DaemonConnectionInfo,
  type DaemonSpawner
} from '../../launch/daemon-spawner'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonRespawnReason } from '../adapter/daemon-pty-adapter-options'
import {
  dropReadoptedSurvivor,
  emitPendingDeaths,
  getDeathTracker,
  incarnationFromHandle,
  incarnationFromIdentity,
  markKeyRetired,
  markPendingEligibleForFlush,
  observeDirectAuthenticatedLive,
  pickNewerCandidate,
  recordPendingDeath,
  retireAttributedIncumbents,
  retireProvenIncarnation,
  reviveObservedIncarnation,
  runSerializedRecovery,
  sameObservedIncarnation,
  selectActiveIncarnation,
  type DaemonDeathTracker
} from './daemon-death-tracker'
import { isDaemonRestartInFlight, LocalPtyProviderChangedError } from './daemon-restart-state'

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function scheduleVetoFlush(tracker: DaemonDeathTracker): void {
  const reversibleFence = pendingHostQuitVeto() ?? pendingHostUninstallValidation()
  if (
    !reversibleFence ||
    tracker.vetoFlushScheduled ||
    !tracker.pending.some((item) => item.eligibleForFlush === true)
  ) {
    return
  }
  tracker.vetoFlushScheduled = true
  void reversibleFence.finally(() => {
    tracker.vetoFlushScheduled = false
    if (!isHostStoppingOrShuttingDown()) {
      emitPendingDeaths(tracker, { eligibleOnly: true })
    } else {
      // Another reversible fence (e.g. quit pending behind uninstall validation) may still be open.
      scheduleVetoFlush(tracker)
    }
  })
}

function flushOrDeferEligibleDeaths(tracker: DaemonDeathTracker): void {
  if (!isHostStoppingOrShuttingDown()) {
    emitPendingDeaths(tracker, { eligibleOnly: true })
    return
  }
  scheduleVetoFlush(tracker)
}

/** Mark an incarnation retired once a user-initiated restart proves it stopped the daemon. */
export function noteDaemonIncarnationRetiredByRestart(
  spawner: DaemonSpawner,
  identity: DaemonEndpointIdentity
): void {
  retireProvenIncarnation(getDeathTracker(spawner), identity)
}

/** Revive a daemon observed live on direct authenticated reconnect so future exits are never suppressed. */
export function noteDaemonIncarnationObservedLive(
  spawner: DaemonSpawner,
  identity: DaemonEndpointIdentity
): void {
  observeDirectAuthenticatedLive(getDeathTracker(spawner), identity)
}

/** Flush any pre-existing already-dead throttled incarnation once manual restart commits recovery. */
export function reconcilePendingDeathsOnRestartCommit(spawner: DaemonSpawner): void {
  const tracker = getDeathTracker(spawner)
  const nextInc = incarnationFromHandle(spawner.getHandle())
  if (nextInc) {
    // A late timeout from the outgoing adapter must never emit or retire the newly committed successor.
    tracker.pending = tracker.pending.filter((item) => !sameObservedIncarnation(item, nextInc))
  }
  markPendingEligibleForFlush(tracker)
  flushOrDeferEligibleDeaths(tracker)
  reviveObservedIncarnation(tracker, nextInc)
}

export function createCurrentDaemonRespawnHandler(
  spawner: DaemonSpawner,
  getLastAuthenticatedIdentity?: () => DaemonEndpointIdentity | null,
  isAdapterClosed?: () => boolean
): (reason: DaemonRespawnReason) => Promise<(() => void) | undefined> {
  const tracker = getDeathTracker(spawner)

  return (reason) => {
    const entryShutdownGen = spawner.getShutdownGeneration()
    const entryRecoverySeq = tracker.completedRecoverySeq
    const observedAtCall =
      reason === 'daemon_died'
        ? selectActiveIncarnation(
            incarnationFromHandle(spawner.getHandle()),
            incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null),
            tracker
          )
        : null

    return runSerializedRecovery(tracker, async () => {
      if (spawner.getShutdownGeneration() !== entryShutdownGen || isAdapterClosed?.() === true) {
        throw new Error('Daemon respawn canceled during shutdown')
      }
      if (isDaemonRestartInFlight()) {
        // Carry a still-unretired observed death into restart reconciliation unless an earlier call already recovered it.
        if (
          reason === 'daemon_died' &&
          tracker.completedRecoverySeq === entryRecoverySeq &&
          observedAtCall &&
          (!observedAtCall.key || !tracker.retiredKeys.has(observedAtCall.key))
        ) {
          recordPendingDeath(tracker, observedAtCall)
        }
        throw new LocalPtyProviderChangedError()
      }
      const launchSignal = getHostDaemonLaunchSignal()

      if (reason !== 'daemon_died') {
        const handleBefore = incarnationFromHandle(spawner.getHandle())
        const observedBefore = tracker.lastObservedLive
        const authBefore = incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null)
        const activeBefore = selectActiveIncarnation(handleBefore, authBefore, tracker)
        const priorCandidates = [activeBefore, handleBefore, observedBefore, authBefore]
        const activeHasAbnormalExit = (): boolean =>
          activeBefore !== null &&
          (!activeBefore.key || !tracker.retiredKeys.has(activeBefore.key)) &&
          hasAbnormalDaemonExit(undefined, {
            pid: activeBefore.pid,
            launchNonce: activeBefore.nonce,
            startedAtMs: activeBefore.startedAtMs
          })
        let incumbentReplaced = false
        const onIncumbentReplaced = (incumbent: DaemonPidOwner | null): boolean => {
          if (incumbent) {
            incumbentReplaced = true
            retireProvenIncarnation(tracker, incumbent, priorCandidates)
            return true
          }
          if (activeHasAbnormalExit()) {
            return false
          }
          incumbentReplaced = true
          retireAttributedIncumbents(tracker, priorCandidates)
          return true
        }
        try {
          // Preserve the live handle if throttled so a subsequent death is still observed.
          await spawner.ensureRunning(undefined, undefined, undefined, {
            clearHandleOnAdmit: true,
            replaceReason: reason,
            onIncumbentReplaced
          })
        } catch (error) {
          if (!incumbentReplaced && activeHasAbnormalExit()) {
            recordPendingDeath(tracker, activeBefore)
            if (
              !(error instanceof DaemonCrashLoopError) &&
              !launchSignal.aborted &&
              !isAbortError(error) &&
              spawner.getShutdownGeneration() === entryShutdownGen
            ) {
              markPendingEligibleForFlush(tracker)
              flushOrDeferEligibleDeaths(tracker)
            }
          } else if (
            !incumbentReplaced &&
            activeBefore &&
            !tracker.retiredKeys.has(activeBefore.key ?? '')
          ) {
            const currentLive =
              tracker.lastObservedLive &&
              !tracker.retiredKeys.has(tracker.lastObservedLive.key ?? '')
                ? tracker.lastObservedLive
                : null
            tracker.lastObservedLive = currentLive
              ? pickNewerCandidate(activeBefore, currentLive)
              : activeBefore
          }
          throw error
        }
        const nextHandle = spawner.getHandle()
        const release = takeDaemonAdoptionLeaseRelease(nextHandle)
        if (spawner.getShutdownGeneration() !== entryShutdownGen) {
          release?.()
          throw new Error('Daemon respawn canceled during shutdown')
        }
        const nextInc = incarnationFromHandle(nextHandle)
        tracker.completedRecoverySeq++
        dropReadoptedSurvivor(tracker, nextHandle, nextInc)
        // If intentional replacement succeeded with a different daemon without any proven/attributed stop,
        // activeBefore crashed before cleanup could retire it — unless concurrently retired already.
        if (
          !incumbentReplaced &&
          activeBefore &&
          (!activeBefore.key || !tracker.retiredKeys.has(activeBefore.key)) &&
          nextInc &&
          !sameObservedIncarnation(activeBefore, nextInc)
        ) {
          recordPendingDeath(tracker, activeBefore)
        }
        markPendingEligibleForFlush(tracker)
        flushOrDeferEligibleDeaths(tracker)
        if (nextInc) {
          for (const prior of priorCandidates) {
            if (prior?.key && !sameObservedIncarnation(prior, nextInc)) {
              markKeyRetired(tracker, prior.key)
            }
          }
          reviveObservedIncarnation(tracker, nextInc)
        }
        return release
      }

      const currentHandleInc = incarnationFromHandle(spawner.getHandle())
      // Coalesce duplicate death reports if an earlier queued recovery already succeeded and installed a live handle.
      if (tracker.completedRecoverySeq !== entryRecoverySeq && currentHandleInc) {
        return undefined
      }

      const authInc = incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null)
      recordPendingDeath(tracker, selectActiveIncarnation(currentHandleInc, authInc, tracker))
      spawner.resetHandle()

      try {
        await spawner.ensureRunning(undefined, undefined, undefined, {
          onIncumbentReplaced: (incumbent) => {
            if (incumbent) {
              retireProvenIncarnation(tracker, incumbent)
            }
          }
        })
      } catch (error) {
        if (
          !(error instanceof DaemonCrashLoopError) &&
          !launchSignal.aborted &&
          !isAbortError(error) &&
          spawner.getShutdownGeneration() === entryShutdownGen
        ) {
          markPendingEligibleForFlush(tracker)
          flushOrDeferEligibleDeaths(tracker)
        }
        throw error
      }

      const nextHandle = spawner.getHandle()
      const release = takeDaemonAdoptionLeaseRelease(nextHandle)
      if (spawner.getShutdownGeneration() !== entryShutdownGen) {
        release?.()
        throw new Error('Daemon respawn canceled during shutdown')
      }
      const nextInc = incarnationFromHandle(nextHandle)
      tracker.completedRecoverySeq++
      dropReadoptedSurvivor(tracker, nextHandle, nextInc)
      markPendingEligibleForFlush(tracker)
      flushOrDeferEligibleDeaths(tracker)
      reviveObservedIncarnation(tracker, nextInc)
      return release
    })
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
    () => adapter?.getLastAuthenticatedDaemonIdentity() ?? null,
    () => adapter?.isPermanentlyClosed() === true
  )
  adapter = new DaemonPtyAdapter({
    ...info,
    pidPath: getDaemonPidPath(runtimeDir),
    profileScope: runtimeDir,
    runtimeDir,
    packagedAppVersion: spawner.staleDaemonRecycleVersion,
    historyPath,
    respawn,
    onAuthenticatedIdentity: (identity) => noteDaemonIncarnationObservedLive(spawner, identity),
    onIdleRetirementAccepted: (identity) => noteDaemonIncarnationRetiredByRestart(spawner, identity)
  })
  return adapter
}
