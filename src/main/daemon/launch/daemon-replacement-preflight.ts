import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { DaemonReplaceReason } from '../../../shared/telemetry/daemon-lifecycle-telemetry'
import { migrateLegacyDaemonScope } from '../process-scopes/daemon-cgroup-scope'
import {
  recheckHealthAfterTasksMaxRelax,
  relaxAdoptedDaemonScopeTasksMax
} from '../process-scopes/daemon-scope-tasks-max'
import { isDaemonStaleForCurrentBundle } from './daemon-bundle-staleness'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { checkDaemonHealth, getMacDaemonSystemResolverHealth } from '../health/daemon-health'
import {
  DAEMON_SOCKET_PROBE_TIMEOUT_MS,
  getAliveDaemonSessionCount,
  probeDaemonSocket as probeSocket
} from './daemon-launch-paths'
import { trackDaemonReplaced } from '../observability/daemon-lifecycle-event'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../endpoint/publication/daemon-endpoint-probe'
import { readPidRecord } from './daemon-cleanup-probes'
import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'
import { daemonMayStillRunFromPidRecord } from './daemon-legacy-process-liveness'
import { inspectProcessLiveness } from '../endpoint/identity/daemon-process-inspection'
import { getDaemonLaunchIdentity } from '../endpoint/identity/daemon-pid-identity'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import {
  readDaemonPidRecordAsync,
  sameEndpointIdentity,
  type DaemonPidOwner
} from '../endpoint/identity/daemon-endpoint-incarnation'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'
import { getDaemonPidPath, type DaemonProcessHandle } from './daemon-spawner'
export type { DaemonLaunchPolicy } from './daemon-spawner-types'
import { killStaleDaemon } from './daemon-stale-kill'
import { replaceStaleOrMismatchedDaemon } from './daemon-stale-replacement'
import { getMacDaemonTccAttributionHealth } from '../permissions/daemon-tcc-attribution'
import { inspectDaemonHostImage } from '../executable-host/linux/daemon-host-image'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import type { DaemonClient } from '../transport/client/daemon-client'
import type { LiveHandoverAttemptResult } from './daemon-live-handover'

// Cap rapid hello-reset retries as well as elapsed time to prevent a hot loop.
export const WEDGED_DAEMON_GRACE_RETRIES = 11

type PreserveDaemon = (
  mode?: 'degraded-new-pty-fallback',
  connectedClient?: DaemonClient
) => Promise<DaemonProcessHandle>

type LiveHandoverFn = (options?: {
  incumbentIdentity?: DaemonEndpointIdentity
  incumbentPid?: number
  incumbentClient?: DaemonClient
}) => Promise<LiveHandoverAttemptResult>

type ReplacementPreflightOptions = {
  runtimeDir: string
  socketPath: string
  tokenPath: string
  entryPath: string
  /** Absolute deadline for the whole adopt-or-replace decision; see DAEMON_RECOVERY_BUDGET_MS. */
  recoveryDeadlineMs: number
  attributedReason: DaemonReplaceReason | null
  initialOwner: DaemonPidOwner | null
  restartOwner?: DaemonEndpointIdentity | null
  isRestartCanceled?: () => boolean
  isRestartInFlight?: () => boolean
  adoptionIdentity: DaemonEndpointIdentity | null
  releaseAdoptionClient: () => void
  takeAdoptionClient: () => DaemonClient | null
  preserveDaemon: PreserveDaemon
  tryLiveHandover?: LiveHandoverFn
  launchNonce: string
  signal?: AbortSignal
  onIncumbentReplaced?: (identity: DaemonPidOwner | null) => void
}

export async function reclaimPreviousBootDaemonPid(
  pidPath: string,
  socketPath: string,
  isCanceled: () => boolean,
  expected?: DaemonPidOwner
): Promise<boolean> {
  const record = await readPidRecord(pidPath)
  if (!record || (expected && !sameEndpointIdentity(expected, record.owner))) {
    return false
  }
  // Another cleanup can temporarily hold the path, so prove exit from the captured record.
  return (
    !(await daemonMayStillRunFromPidRecord(record.contents)) &&
    !isCanceled() &&
    endpointIsProvenDead(await probeSocketConnect(socketPath)) &&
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
  // A restart can join an ordinary startup while it is probing the incumbent.
  const mayReplace = () =>
    !isAborted() &&
    (options.restartOwner === undefined
      ? !options.isRestartInFlight?.()
      : !!options.restartOwner &&
        !!incumbent &&
        sameEndpointIdentity(options.restartOwner, incumbent))
  const isCanceled = () => !mayReplace()
  const pidPath = getDaemonPidPath(runtimeDir)
  const probeHealth = () => checkDaemonHealth(socketPath, tokenPath)
  const reprobeOwner = async (): Promise<DaemonProcessHandle> => {
    options.signal?.throwIfAborted()
    const currentHealth = await probeHealth()
    options.signal?.throwIfAborted()
    return preserveDaemon(currentHealth === 'healthy' ? undefined : 'degraded-new-pty-fallback')
  }
  const retireIdle = async (reason: DaemonReplaceReason): Promise<DaemonProcessHandle | null> => {
    options.signal?.throwIfAborted()
    if (!mayReplace() || !incumbent?.launchNonce || incumbent.startedAtMs === null) {
      return reprobeOwner()
    }
    const current = await readDaemonPidRecordAsync(pidPath)
    if (current && !sameEndpointIdentity(incumbent, current)) {
      releaseAdoptionClient()
      return reprobeOwner()
    }
    const { pid, startedAtMs, launchNonce } = incumbent
    const expected = { pid, startedAtMs, launchNonce }
    if (reason === 'different_app_path' || reason === 'stale_bundle') {
      const staleParams = {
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
      }
      return replaceStaleOrMismatchedDaemon(staleParams, {
        cleanupIdleDaemon: cleanupDaemonForProtocol
      })
    }
    // Keep the adoption connection through shutdownIfIdle so the last disconnect cannot retire it first.
    const { cleaned } = await cleanupDaemonForProtocol(runtimeDir, PROTOCOL_VERSION, expected, {
      idleOnly: true,
      isCanceled,
      existingClient: takeAdoptionClient() ?? undefined
    })
    if (!cleaned) {
      return reprobeOwner()
    }
    trackDaemonReplaced(reason === 'failed_health_check' ? (attributedReason ?? reason) : reason, 0)
    options.onIncumbentReplaced?.(expected)
    return null
  }
  const pidRecord = await readDaemonPidRecordAsync(pidPath)
  if (pidRecord && adoptionIdentity && !sameEndpointIdentity(adoptionIdentity, pidRecord)) {
    releaseAdoptionClient()
    return reprobeOwner()
  }
  const observed = adoptionIdentity ?? pidRecord
  if (observed && (!incumbent || !sameEndpointIdentity(incumbent, observed))) {
    return reprobeOwner()
  }
  if (!mayReplace() && adoptionIdentity) {
    return reprobeOwner()
  }
  let health = await probeHealth()
  // A daemon whose scope already hit DefaultTasksMax fails the PTY spawn health check; lift its cap and recheck.
  if (pidRecord && (health === 'healthy' || health === 'pty-spawn-unhealthy')) {
    health = await recheckHealthAfterTasksMaxRelax(
      health,
      () => relaxAdoptedDaemonScopeTasksMax(pidRecord.pid, { deadlineMs: recoveryDeadlineMs }),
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
      (await relaxAdoptedDaemonScopeTasksMax(pidRecord.pid, { deadlineMs: recoveryDeadlineMs }))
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
  let liveSessionCount = await getAliveDaemonSessionCount(socketPath, tokenPath, recoveryDeadlineMs)
  // Retry transient, reachable wedges within the startup budget; rejected handshakes cannot be adopted.
  let graceRetry = 0
  while (
    liveSessionCount === null &&
    health !== 'rejected' &&
    graceRetry < WEDGED_DAEMON_GRACE_RETRIES &&
    Date.now() < recoveryDeadlineMs &&
    (await probeSocket(
      socketPath,
      Math.max(1, Math.min(DAEMON_SOCKET_PROBE_TIMEOUT_MS, recoveryDeadlineMs - Date.now()))
    ))
  ) {
    liveSessionCount = await getAliveDaemonSessionCount(socketPath, tokenPath, recoveryDeadlineMs)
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
    return reprobeOwner()
  }

  // Only an unresponsive or rejecting incumbent can need process-level recovery.
  releaseAdoptionClient()
  options.signal?.throwIfAborted()
  // Discovery may reclaim a dead record, but a PID snapshot is never a new approval.
  if (
    !mayReplace() &&
    incumbent &&
    !(await reclaimPreviousBootDaemonPid(pidPath, socketPath, isAborted, incumbent)) &&
    inspectProcessLiveness(incumbent.pid).status !== 'exited'
  ) {
    throw new DaemonEndpointOwnershipError('Terminal daemon recovery requires a new confirmation')
  }
  const killOutcome = await killStaleDaemon(runtimeDir, socketPath, tokenPath, undefined, {
    isCanceled: isAborted,
    maySignal: mayReplace,
    expectedOwner: incumbent
  })
  if (killOutcome.killed) {
    // Record proven replacement BEFORE reprobe so concurrent adoption still emits replaced and never died_respawn.
    trackDaemonReplaced(attributedReason ?? 'failed_health_check', attributedReason ? 0 : null)
    if (incumbent) {
      options.onIncumbentReplaced?.(incumbent)
    }
  }
  if (killOutcome.liveOwnerSurvived) {
    try {
      return await reprobeOwner()
    } catch {
      options.signal?.throwIfAborted()
      throw new DaemonEndpointOwnershipError(
        'Daemon replacement aborted: the existing daemon could not be confirmed stopped'
      )
    }
  }
  if (!killOutcome.killed && attributedReason) {
    trackDaemonReplaced(attributedReason, 0)
    options.onIncumbentReplaced?.(null)
  }
  return null
}
