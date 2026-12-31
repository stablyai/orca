import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { DaemonReplaceReason } from '#shared/telemetry/daemon-lifecycle-telemetry'
import { migrateLegacyDaemonScope } from '../process-scopes/daemon-cgroup-scope'
import * as tasksMax from '../process-scopes/daemon-scope-tasks-max'
import { isDaemonStaleForCurrentBundle } from './daemon-bundle-staleness'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { checkDaemonHealth, getMacDaemonSystemResolverHealth } from '../health/daemon-health'
import * as launchPaths from './daemon-launch-paths'
import { trackDaemonReplaced } from '../observability/daemon-lifecycle-event'
import { getDaemonLaunchIdentity } from '../endpoint/identity/daemon-pid-identity'
import * as incarnation from '../endpoint/identity/daemon-endpoint-incarnation'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'
import { getDaemonPidPath, type DaemonProcessHandle } from './daemon-spawner'
import type { ReplacementPreflightOptions } from './daemon-spawner-types'
export type { DaemonLaunchPolicy } from './daemon-spawner-types'
import { mayChangeDaemonRuntime } from './daemon-wanted-runtime'
import { killStaleDaemon } from './daemon-stale-kill'
import * as preflightGuard from './daemon-preflight-guard'
import {
  canLaunchAfterPreservedExit,
  waitForUnattributedObservedExit
} from './daemon-guard-liveness'
import * as staleReplacement from './daemon-stale-replacement'
export const reclaimPreviousBootDaemonPid = staleReplacement.reclaimPreviousBootDaemonPid
import { getMacDaemonTccAttributionHealth } from '../permissions/daemon-tcc-attribution'
import { inspectDaemonHostImage } from '../executable-host/linux/daemon-host-image'
import {
  DaemonConnectTimeoutError,
  DaemonHelloTimeoutError
} from '../protocol/daemon-connection-error'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'

// Cap rapid hello-reset retries as well as elapsed time to prevent a hot loop.
const WEDGED_DAEMON_GRACE_RETRIES = 11

export async function prepareDaemonReplacement(
  options: ReplacementPreflightOptions
): Promise<DaemonProcessHandle | null> {
  const { runtimeDir, socketPath, tokenPath, recoveryDeadlineMs, initialOwner: incumbent } = options
  const { adoptionIdentity, preserveDaemon } = options
  const isAborted = () => options.signal?.aborted === true || options.isRestartCanceled?.() === true
  let blockedByRestart = false
  const mayReplace = () =>
    !blockedByRestart &&
    preflightGuard.mayReplacePreflightIncumbent(isAborted(), options, incumbent, () => {
      blockedByRestart = true
    })
  const pidPath = getDaemonPidPath(runtimeDir)
  const { owners: observedProbeOwners, note: noteProbeOwner } =
    preflightGuard.createProbeOwnerTracker(incumbent, options.onIncumbentReplaced)
  const probeHealth = () => checkDaemonHealth(socketPath, tokenPath, noteProbeOwner)
  const ownershipError = (message: string) =>
    new DaemonEndpointOwnershipError(
      message,
      isAborted() || blockedByRestart ? { canceled: true } : undefined
    )
  // Only owners that authenticated on the endpoint become launch guards; a PID record proves no live process.
  const authenticatedOwners = () => [...observedProbeOwners, adoptionIdentity]
  const wrapPreserveError = (error: unknown): never =>
    preflightGuard.throwPreflightPreserveError({
      error,
      unprovenOwners: authenticatedOwners(),
      requireOwnershipError: true,
      signal: options.signal,
      blocked: blockedByRestart || options.isRestartCanceled?.() === true,
      ownershipError,
      onIncumbentReplaced: options.onIncumbentReplaced
    })
  let pidRecord: Awaited<ReturnType<typeof incarnation.readDaemonPidRecordAsync>> = null
  const retainOthers = (h: DaemonProcessHandle) =>
    preflightGuard.retainDifferingObservedOwners(
      h,
      authenticatedOwners(),
      options.onIncumbentReplaced
    )
  const preserveObserved: typeof preserveDaemon = async (mode, connectedClient) => {
    try {
      return retainOthers(await preserveDaemon(mode, connectedClient))
    } catch (error) {
      return wrapPreserveError(error)
    }
  }
  const reprobeOwner = async (): Promise<DaemonProcessHandle> => {
    options.signal?.throwIfAborted()
    try {
      const currentHealth = await probeHealth()
      options.signal?.throwIfAborted()
      return retainOthers(
        await preserveDaemon(currentHealth === 'healthy' ? undefined : 'degraded-new-pty-fallback')
      )
    } catch (error) {
      return wrapPreserveError(error)
    }
  }
  const retireIdle = async (reason: DaemonReplaceReason): Promise<DaemonProcessHandle | null> => {
    options.signal?.throwIfAborted()
    const target = incumbent ?? adoptionIdentity
    if (!mayReplace() || !target?.launchNonce || target.startedAtMs === null) {
      return reprobeOwner()
    }
    const current = await incarnation.readDaemonPidRecordAsync(pidPath)
    if (current && !incarnation.sameEndpointIdentity(target, current)) {
      options.releaseAdoptionClient()
      return reprobeOwner()
    }
    const { pid, startedAtMs, launchNonce } = target
    const expected = { pid, startedAtMs, launchNonce }
    if (
      reason === 'different_app_path' ||
      reason === 'stale_bundle' ||
      reason === 'runtime_changed'
    ) {
      return staleReplacement.replaceStaleOrMismatchedDaemon(
        {
          runtimeDir,
          reason,
          expectedOwner: expected,
          pidRecordPid: pid,
          isCanceled: () => !mayReplace(),
          releaseAdoptionClient: options.releaseAdoptionClient,
          takeAdoptionClient: options.takeAdoptionClient,
          preserveDaemon: preserveObserved,
          tryLiveHandover: options.tryLiveHandover,
          onIncumbentReplaced: options.onIncumbentReplaced
        },
        { cleanupIdleDaemon: cleanupDaemonForProtocol }
      )
    }
    const { cleaned } = await cleanupDaemonForProtocol(runtimeDir, PROTOCOL_VERSION, expected, {
      idleOnly: true,
      isCanceled: () => !mayReplace(),
      existingClient: options.takeAdoptionClient() ?? undefined,
      onShutdownAccepted: () => {
        trackDaemonReplaced(
          reason === 'failed_health_check' ? (options.attributedReason ?? reason) : reason,
          0
        )
        options.onIncumbentReplaced?.(expected, { provenStopped: false })
      },
      onLiveOwnerObserved: (o) => options.onIncumbentReplaced?.(o, { unprovenLiveOwner: true })
    })
    if (!cleaned) {
      return reprobeOwner()
    }
    options.onIncumbentReplaced?.(expected, { confirmedAbsentOnly: true })
    return null
  }
  pidRecord = await incarnation.readDaemonPidRecordAsync(pidPath)
  if (
    pidRecord &&
    adoptionIdentity &&
    !incarnation.sameEndpointIdentity(adoptionIdentity, pidRecord)
  ) {
    options.releaseAdoptionClient()
    return reprobeOwner()
  }
  const canRecoverIntentionalDead = () =>
    preflightGuard.canRecoverProvenDeadObserved(mayReplace(), options.attributedReason, socketPath)
  const observed = adoptionIdentity ?? pidRecord
  if (observed && (!incumbent || !incarnation.sameEndpointIdentity(incumbent, observed))) {
    if (incumbent || !adoptionIdentity || pidRecord || !(await canRecoverIntentionalDead())) {
      return reprobeOwner()
    }
    options.onIncumbentReplaced?.(adoptionIdentity, { unprovenLiveOwner: true })
  }
  if (options.adoptOnly) {
    if (
      !adoptionIdentity &&
      (await canLaunchAfterPreservedExit(
        { socketPath, tokenPath, pidPath },
        incumbent,
        mayReplace,
        options.signal
      )) &&
      mayReplace()
    ) {
      return null
    }
    return reprobeOwner()
  }
  if (!mayReplace() && adoptionIdentity) {
    return reprobeOwner()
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
    if (pidRecord) {
      const migrated = await migrateLegacyDaemonScope(pidRecord.pid, options.launchNonce)
      const relaxed =
        !migrated &&
        (await tasksMax.relaxAdoptedDaemonScopeTasksMax(pidRecord.pid, {
          deadlineMs: recoveryDeadlineMs
        }))
      if (migrated || relaxed) {
        console.warn(
          migrated
            ? `[daemon] Migrated adopted daemon PID ${pidRecord.pid} out of legacy app scope into a durable scope`
            : `[daemon] Lifted DefaultTasksMax on adopted daemon PID ${pidRecord.pid}'s durable scope`
        )
      }
    }
    // Check image loss before path mismatch can preserve it as a normal target for fresh terminals.
    if (inspectDaemonHostImage(pidRecord).verdict === 'severed') {
      return retireIdle('severed_host_image')
    }
    if ((await getMacDaemonSystemResolverHealth(socketPath, tokenPath)) === 'unhealthy') {
      return retireIdle('unhealthy_resolver')
    }
    // Protocol health does not prove the launching app bundle still exists or matches.
    const identity = await getDaemonLaunchIdentity(
      runtimeDir,
      socketPath,
      tokenPath,
      options.entryPath
    )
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
    const running = { runtimeDir, socketPath, tokenPath, runtime: adoptionIdentity?.runtime }
    if (await mayChangeDaemonRuntime(running, options.wantedRuntime)) {
      return retireIdle('runtime_changed')
    }
    if ((await getMacDaemonTccAttributionHealth(runtimeDir, socketPath, tokenPath)) === 'severed') {
      return retireIdle('severed_tcc_attribution')
    }
    return preserveObserved()
  }

  // Health checks can time out on live daemons; ask for sessions before replacing.
  let isSilent: boolean | undefined
  const noteCountFailure = (error: unknown): void => {
    // A connect timeout means silence only until a real verdict: the last attempt may have had no time left to connect.
    if (error instanceof DaemonConnectTimeoutError) {
      isSilent ??= true
    } else {
      isSilent = error instanceof DaemonHelloTimeoutError
    }
  }
  const { liveSessionCount, graceRetry } = await preflightGuard.countDaemonSessionsWithGrace({
    countSessions: () =>
      launchPaths.getAliveDaemonSessionCount(
        socketPath,
        tokenPath,
        recoveryDeadlineMs,
        undefined,
        noteProbeOwner,
        noteCountFailure
      ),
    probeSocket: (timeoutMs) => launchPaths.probeDaemonSocket(socketPath, timeoutMs),
    probeTimeoutMs: launchPaths.DAEMON_SOCKET_PROBE_TIMEOUT_MS,
    recoveryDeadlineMs,
    maxGraceRetries: WEDGED_DAEMON_GRACE_RETRIES,
    healthRejected: health === 'rejected'
  })
  if (liveSessionCount !== null && liveSessionCount > 0) {
    if (health === 'pty-spawn-unhealthy') {
      console.warn(
        `[daemon] DEGRADED MODE: preserving daemon that failed the PTY spawn health check because it owns ${liveSessionCount} live session${liveSessionCount === 1 ? '' : 's'}. Existing sessions keep working; fresh terminals run on the local provider WITHOUT daemon persistence until you restart the daemon (Manage Sessions → Restart).`
      )
      return preserveObserved('degraded-new-pty-fallback')
    }
    console.warn(
      `[daemon] Preserving daemon that failed the health check because it owns ${liveSessionCount} live session${liveSessionCount === 1 ? '' : 's'}`
    )
    return preserveObserved()
  }
  if (liveSessionCount !== null || graceRetry > 0 || health === 'rejected') {
    console.warn(
      `[daemon] Daemon failed the health check (health=${health}, liveSessions=${liveSessionCount ?? 'unverifiable'}, graceRetries=${graceRetry})`
    )
  }
  if (liveSessionCount === 0) {
    return retireIdle('failed_health_check')
  }
  const observedOwners = [adoptionIdentity, ...observedProbeOwners]
  const hasObserved = observedOwners.some(Boolean)
  if (health === 'pty-spawn-unhealthy') {
    return reprobeOwner()
  }
  if (hasObserved && options.attributedReason === null) {
    const exited = await waitForUnattributedObservedExit(
      incumbent,
      observedOwners,
      { pidPath, socketPath, tokenPath },
      mayReplace,
      isAborted
    )
    if (!exited || !incumbent) {
      return reprobeOwner()
    }
    options.onIncumbentReplaced?.(incumbent, { confirmedAbsentOnly: true })
    options.releaseAdoptionClient()
    return null
  }
  if (hasObserved && !(await canRecoverIntentionalDead())) {
    return reprobeOwner()
  }
  preflightGuard.markObservedOwnersUnproven(observedOwners, options.onIncumbentReplaced)
  options.releaseAdoptionClient()
  options.signal?.throwIfAborted()
  return await staleReplacement.recoverUnresponsivePreflightIncumbent({
    incumbent,
    callerGuardOwner: preflightGuard.resolvePreflightCallerGuard({
      ...options,
      knownOwner: options.getKnownOwner?.() ?? options.knownOwner ?? null
    }),
    attributedReason: options.attributedReason,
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
        requiredLaunchNonce: preflightGuard.resolvePreflightRequiredNonce(
          options.restartOwner,
          expectedOwner
        ),
        // Keep only a daemon that accepts no connection or never answers: it may just be slow, and a confirmed Restart can stop no other kind.
        preserveHostedWork:
          options.preserveUnresponsiveWork === true && !options.restartOwner && isSilent === true,
        onOwnerConfirmedAbsent
      }),
    reprobeOwner,
    onIncumbentReplaced: options.onIncumbentReplaced
  })
}
