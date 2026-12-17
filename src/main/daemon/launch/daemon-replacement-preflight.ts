import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { DaemonReplaceReason } from '../../../shared/telemetry/daemon-lifecycle-telemetry'
import { migrateLegacyDaemonScope } from '../process-scopes/daemon-cgroup-scope'
import * as tasksMax from '../process-scopes/daemon-scope-tasks-max'
import { isDaemonStaleForCurrentBundle } from './daemon-bundle-staleness'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { checkDaemonHealth, getMacDaemonSystemResolverHealth } from '../health/daemon-health'
import * as launchPaths from './daemon-launch-paths'
import { trackDaemonReplaced } from '../observability/daemon-lifecycle-event'
import * as endpointProbe from '../endpoint/publication/daemon-endpoint-probe'
import { readPidRecord } from './daemon-cleanup-probes'
import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'
import { daemonMayStillRunFromPidRecord } from './daemon-legacy-process-liveness'
import { getDaemonLaunchIdentity } from '../endpoint/identity/daemon-pid-identity'
import * as incarnation from '../endpoint/identity/daemon-endpoint-incarnation'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'
import { getDaemonPidPath, type DaemonProcessHandle } from './daemon-spawner'
import type { ReplacementPreflightOptions } from './daemon-spawner-types'
export type { DaemonLaunchPolicy } from './daemon-spawner-types'
import { killStaleDaemon } from './daemon-stale-kill'
import * as staleReplacement from './daemon-stale-replacement'
import { getMacDaemonTccAttributionHealth } from '../permissions/daemon-tcc-attribution'
import { inspectDaemonHostImage } from '../executable-host/linux/daemon-host-image'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'

// Cap rapid hello-reset retries as well as elapsed time to prevent a hot loop.
export const WEDGED_DAEMON_GRACE_RETRIES = 11

export async function reclaimPreviousBootDaemonPid(
  pidPath: string,
  socketPath: string,
  isCanceled: () => boolean,
  expected?: incarnation.DaemonPidOwner
): Promise<boolean> {
  const record = await readPidRecord(pidPath)
  if (!record || (expected && !incarnation.sameEndpointIdentity(expected, record.owner))) {
    return false
  }
  // Another cleanup can temporarily hold the path, so prove exit from the captured record.
  return (
    !(await daemonMayStillRunFromPidRecord(record.contents)) &&
    !isCanceled() &&
    endpointProbe.endpointIsProvenDead(await endpointProbe.probeSocketConnect(socketPath)) &&
    claimAndUnlinkDaemonPidFile(pidPath, (text) => text === record.contents && !isCanceled())
  )
}

export async function prepareDaemonReplacement(
  options: ReplacementPreflightOptions
): Promise<DaemonProcessHandle | null> {
  const {
    runtimeDir,
    socketPath,
    tokenPath,
    entryPath,
    recoveryDeadlineMs,
    attributedReason,
    initialOwner: incumbent,
    adoptionIdentity,
    releaseAdoptionClient,
    takeAdoptionClient,
    preserveDaemon,
    tryLiveHandover,
    launchNonce
  } = options
  const isAborted = () => options.signal?.aborted === true || options.isRestartCanceled?.() === true
  let blockedByRestart = false
  // A restart can join an ordinary startup while it is probing the incumbent.
  const mayReplace = () => {
    if (isAborted()) {
      return false
    }
    if (options.restartOwner === undefined) {
      const blocked = options.isRestartInFlight?.() === true
      blockedByRestart ||= blocked
      return !blocked
    }
    if (options.restartOwnerStopped) {
      return false
    }
    return (
      !!options.restartOwner &&
      !!incumbent &&
      incarnation.sameEndpointIdentity(options.restartOwner, incumbent)
    )
  }
  const isCanceled = () => !mayReplace()
  const pidPath = getDaemonPidPath(runtimeDir)
  const probeHealth = () => checkDaemonHealth(socketPath, tokenPath)
  const ownershipError = (message: string) =>
    new DaemonEndpointOwnershipError(
      message,
      isAborted() || blockedByRestart ? { canceled: true } : undefined
    )
  const reprobeOwner = async (
    unprovenOwner?: incarnation.DaemonPidOwner | null
  ): Promise<DaemonProcessHandle> => {
    options.signal?.throwIfAborted()
    try {
      const currentHealth = await probeHealth()
      options.signal?.throwIfAborted()
      return await preserveDaemon(
        currentHealth === 'healthy' ? undefined : 'degraded-new-pty-fallback'
      )
    } catch (error) {
      if (unprovenOwner) {
        options.onIncumbentReplaced?.(unprovenOwner, { unprovenLiveOwner: true })
      }
      options.signal?.throwIfAborted()
      const blocked = blockedByRestart || options.isRestartCanceled?.() === true
      if (blocked || (unprovenOwner && !(error instanceof DaemonEndpointOwnershipError))) {
        throw ownershipError(
          blocked
            ? 'Daemon replacement aborted: a restart blocked adoption of the existing daemon'
            : 'Daemon replacement aborted: the existing daemon could not be confirmed stopped'
        )
      }
      throw error
    }
  }
  const retireIdle = async (reason: DaemonReplaceReason): Promise<DaemonProcessHandle | null> => {
    options.signal?.throwIfAborted()
    if (!mayReplace() || !incumbent?.launchNonce || incumbent.startedAtMs === null) {
      return reprobeOwner(incumbent)
    }
    const current = await incarnation.readDaemonPidRecordAsync(pidPath)
    if (current && !incarnation.sameEndpointIdentity(incumbent, current)) {
      releaseAdoptionClient()
      return reprobeOwner(current)
    }
    const { pid, startedAtMs, launchNonce } = incumbent
    const expected = { pid, startedAtMs, launchNonce }
    if (reason === 'different_app_path' || reason === 'stale_bundle') {
      return staleReplacement.replaceStaleOrMismatchedDaemon(
        {
          runtimeDir,
          stalePackagedBundle: reason === 'stale_bundle',
          expectedOwner: expected,
          pidRecordPid: pid,
          isCanceled,
          releaseAdoptionClient,
          takeAdoptionClient,
          preserveDaemon,
          tryLiveHandover,
          onIncumbentReplaced: options.onIncumbentReplaced
        },
        { cleanupIdleDaemon: cleanupDaemonForProtocol }
      )
    }
    const { cleaned } = await cleanupDaemonForProtocol(runtimeDir, PROTOCOL_VERSION, expected, {
      idleOnly: true,
      isCanceled,
      existingClient: takeAdoptionClient() ?? undefined,
      onShutdownAccepted: () => {
        trackDaemonReplaced(
          reason === 'failed_health_check' ? (attributedReason ?? reason) : reason,
          0
        )
        options.onIncumbentReplaced?.(expected, { provenStopped: false })
      }
    })
    if (!cleaned) {
      return reprobeOwner(expected)
    }
    options.onIncumbentReplaced?.(expected, { confirmedAbsentOnly: true })
    return null
  }
  const pidRecord = await incarnation.readDaemonPidRecordAsync(pidPath)
  if (
    pidRecord &&
    adoptionIdentity &&
    !incarnation.sameEndpointIdentity(adoptionIdentity, pidRecord)
  ) {
    releaseAdoptionClient()
    return reprobeOwner(pidRecord)
  }
  const observed = adoptionIdentity ?? pidRecord
  if (observed && (!incumbent || !incarnation.sameEndpointIdentity(incumbent, observed))) {
    return reprobeOwner(observed)
  }
  if (!mayReplace() && adoptionIdentity) {
    return reprobeOwner(adoptionIdentity)
  }
  let health = await probeHealth()
  // A daemon whose scope already hit DefaultTasksMax fails the PTY spawn health check; lift its cap and recheck.
  if (pidRecord && (health === 'healthy' || health === 'pty-spawn-unhealthy')) {
    health = await tasksMax.recheckHealthAfterTasksMaxRelax(
      health,
      () =>
        tasksMax.relaxAdoptedDaemonScopeTasksMax(pidRecord.pid, {
          deadlineMs: recoveryDeadlineMs
        }),
      probeHealth,
      () =>
        console.warn(
          `[daemon] Lifted DefaultTasksMax on saturated daemon PID ${pidRecord.pid}'s durable scope; rechecking health`
        )
    )
  }
  if (health === 'healthy') {
    if (pidRecord && (await migrateLegacyDaemonScope(pidRecord.pid, launchNonce))) {
      console.warn(
        `[daemon] Migrated adopted daemon PID ${pidRecord.pid} out of legacy app scope into a durable scope`
      )
    } else if (
      pidRecord &&
      (await tasksMax.relaxAdoptedDaemonScopeTasksMax(pidRecord.pid, {
        deadlineMs: recoveryDeadlineMs
      }))
    ) {
      console.warn(
        `[daemon] Lifted DefaultTasksMax on adopted daemon PID ${pidRecord.pid}'s durable scope`
      )
    }
    // Check image loss before path mismatch can preserve it as a normal target for fresh terminals.
    if (inspectDaemonHostImage(pidRecord).verdict === 'severed') {
      return retireIdle('severed_host_image')
    }
    if ((await getMacDaemonSystemResolverHealth(socketPath, tokenPath)) === 'unhealthy') {
      return retireIdle('unhealthy_resolver')
    }
    // Protocol health does not prove the launching app bundle still exists or matches.
    const identity = await getDaemonLaunchIdentity(runtimeDir, socketPath, tokenPath, entryPath)
    const stalePackagedBundle =
      getAppEnvironment().isPackaged() &&
      (await isDaemonStaleForCurrentBundle(
        runtimeDir,
        socketPath,
        tokenPath,
        getAppEnvironment().getVersion()
      ))
    if (identity === 'mismatch' || stalePackagedBundle) {
      return retireIdle(stalePackagedBundle ? 'stale_bundle' : 'different_app_path')
    }
    if ((await getMacDaemonTccAttributionHealth(runtimeDir, socketPath, tokenPath)) === 'severed') {
      return retireIdle('severed_tcc_attribution')
    }
    return preserveDaemon()
  }

  // Health checks can time out on live daemons; ask for sessions before replacing.
  const countSessions = () =>
    launchPaths.getAliveDaemonSessionCount(socketPath, tokenPath, recoveryDeadlineMs)
  let liveSessionCount = await countSessions()
  // Retry transient, reachable wedges within the startup budget; rejected handshakes cannot be adopted.
  let graceRetry = 0
  while (
    liveSessionCount === null &&
    health !== 'rejected' &&
    graceRetry < WEDGED_DAEMON_GRACE_RETRIES &&
    Date.now() < recoveryDeadlineMs &&
    (await launchPaths.probeDaemonSocket(
      socketPath,
      Math.max(
        1,
        Math.min(launchPaths.DAEMON_SOCKET_PROBE_TIMEOUT_MS, recoveryDeadlineMs - Date.now())
      )
    ))
  ) {
    liveSessionCount = await countSessions()
    graceRetry++
  }
  if (liveSessionCount !== null && liveSessionCount > 0) {
    if (health === 'pty-spawn-unhealthy') {
      console.warn(
        `[daemon] DEGRADED MODE: preserving daemon that failed the PTY spawn health check because it owns ${liveSessionCount} live session${liveSessionCount === 1 ? '' : 's'}. Existing sessions keep working; fresh terminals run on the local provider WITHOUT daemon persistence until you restart the daemon (Manage Sessions → Restart).`
      )
      return preserveDaemon('degraded-new-pty-fallback')
    }
    console.warn(
      `[daemon] Preserving daemon that failed the health check because it owns ${liveSessionCount} live session${liveSessionCount === 1 ? '' : 's'}`
    )
    return preserveDaemon()
  }
  // Distinguish replacement from adoption without reporting cold starts as replacements.
  if (liveSessionCount !== null || graceRetry > 0 || health === 'rejected') {
    console.warn(
      `[daemon] Replacing daemon that failed the health check (health=${health}, liveSessions=${liveSessionCount ?? 'unverifiable'}, graceRetries=${graceRetry})`
    )
  }
  if (liveSessionCount === 0) {
    return retireIdle('failed_health_check')
  }
  if (adoptionIdentity || health === 'pty-spawn-unhealthy') {
    return reprobeOwner(adoptionIdentity ?? pidRecord ?? incumbent)
  }

  // Only an unresponsive or rejecting incumbent can need process-level recovery.
  releaseAdoptionClient()
  options.signal?.throwIfAborted()
  return await staleReplacement.recoverUnresponsivePreflightIncumbent({
    incumbent,
    callerGuardOwner: staleReplacement.resolvePreflightCallerGuard(options),
    attributedReason,
    signal: options.signal,
    mayReplace,
    ownershipError,
    reclaimPreviousBoot: (owner) =>
      reclaimPreviousBootDaemonPid(pidPath, socketPath, isAborted, owner),
    killStale: (expectedOwner, maySignal, onOwnerConfirmedAbsent) =>
      killStaleDaemon(runtimeDir, socketPath, tokenPath, undefined, {
        isCanceled: isAborted,
        maySignal,
        expectedOwner,
        requiredLaunchNonce: staleReplacement.resolvePreflightRequiredNonce(
          options.restartOwner,
          expectedOwner
        ),
        onOwnerConfirmedAbsent
      }),
    reprobeOwner: () => reprobeOwner(),
    onIncumbentReplaced: options.onIncumbentReplaced
  })
}
