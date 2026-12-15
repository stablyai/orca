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
import { getDaemonLaunchIdentity } from '../endpoint/identity/daemon-pid-identity'
import { readDaemonPidRecord } from '../endpoint/identity/daemon-endpoint-incarnation'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'
import { getDaemonPidPath, type DaemonProcessHandle } from './daemon-spawner'
import { killStaleDaemon } from './daemon-stale-kill'
import { getMacDaemonTccAttributionHealth } from '../permissions/daemon-tcc-attribution'
import { inspectDaemonHostImage } from '../executable-host/linux/daemon-host-image'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import type { DaemonClient } from '../transport/client/daemon-client'
import type { HandoverIncumbent, LiveHandoverAttemptResult } from './daemon-live-handover'

// Cap rapid hello-reset retries as well as elapsed time to prevent a hot loop.
export const WEDGED_DAEMON_GRACE_RETRIES = 11

export type DaemonLaunchPolicy = {
  macosLoginSessionWatch?: boolean
  startupTimeoutMs?: number
  spawnAdmission?: 'observe' | 'enforce'
  disableRustDaemon?: boolean
  macLaunchdLabelSuffix?: string
  entryFileName?: 'daemon-entry.js' | 'daemon-relay-entry.js'
}

type PreserveDaemon = (mode?: 'degraded-new-pty-fallback') => Promise<DaemonProcessHandle>

type ReplacementPreflightOptions = {
  runtimeDir: string
  socketPath: string
  tokenPath: string
  entryPath: string
  /** Absolute deadline for the whole adopt-or-replace decision; see DAEMON_RECOVERY_BUDGET_MS. */
  recoveryDeadlineMs: number
  attributedReason: DaemonReplaceReason | null
  releaseAdoptionClient: () => void
  takeAdoptionClient?: () => DaemonClient | null
  preserveDaemon: PreserveDaemon
  tryLiveHandover?: (options?: HandoverIncumbent) => Promise<LiveHandoverAttemptResult>
  launchNonce: string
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
    releaseAdoptionClient,
    takeAdoptionClient,
    preserveDaemon,
    tryLiveHandover,
    launchNonce
  } = options
  let pendingReplacement:
    | {
        reason: Parameters<typeof trackDaemonReplaced>[0]
        liveSessionCount: number | null
      }
    | undefined
  let confirmedReplacement = false
  const probeHealth = () => checkDaemonHealth(socketPath, tokenPath)
  let health = await probeHealth()
  const pidRecord =
    health === 'healthy' || health === 'pty-spawn-unhealthy'
      ? readDaemonPidRecord(getDaemonPidPath(runtimeDir))
      : null
  // A daemon whose scope already hit DefaultTasksMax fails the PTY spawn health check; lift its cap and recheck.
  if (pidRecord) {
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
    const hostImage = inspectDaemonHostImage(pidRecord)
    const resolverHealth =
      hostImage.verdict === 'severed'
        ? null
        : await getMacDaemonSystemResolverHealth(socketPath, tokenPath)
    if (hostImage.verdict === 'severed') {
      const liveSessionCount = await getAliveDaemonSessionCount(
        socketPath,
        tokenPath,
        recoveryDeadlineMs
      )
      if (liveSessionCount !== 0) {
        console.warn(
          liveSessionCount === null
            ? '[daemon] Keeping daemon whose AppImage files are gone because live session state could not be verified'
            : `[daemon] Keeping daemon whose AppImage files are gone because it owns ${liveSessionCount} live session${liveSessionCount === 1 ? '' : 's'}`
        )
        return preserveDaemon('degraded-new-pty-fallback')
      }
      console.warn('[daemon] Replacing idle daemon whose AppImage files are gone')
      pendingReplacement = { reason: 'severed_host_image', liveSessionCount }
      confirmedReplacement = (await cleanupDaemonForProtocol(runtimeDir, PROTOCOL_VERSION)).cleaned
    } else if (resolverHealth === 'unhealthy') {
      const liveSessionCount = await getAliveDaemonSessionCount(
        socketPath,
        tokenPath,
        recoveryDeadlineMs
      )
      if (liveSessionCount !== 0) {
        console.warn(
          liveSessionCount === null
            ? '[daemon] Preserving daemon with unavailable macOS system resolver because live session state could not be verified'
            : `[daemon] Preserving daemon with unavailable macOS system resolver because it owns ${liveSessionCount} live session${liveSessionCount === 1 ? '' : 's'}`
        )
        return preserveDaemon()
      }
      console.warn('[daemon] Replacing daemon with unavailable macOS system resolver')
      pendingReplacement = {
        reason: 'unhealthy_resolver',
        liveSessionCount
      }
      confirmedReplacement = (await cleanupDaemonForProtocol(runtimeDir, PROTOCOL_VERSION)).cleaned
    } else {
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
        // Reuse the connected adoption client for shutdownIfIdle so disconnecting it first
        // cannot trigger idle self-retirement before cleanupDaemonForProtocol connects.
        const adoptionClientForIdleCleanup = takeAdoptionClient?.() ?? undefined
        if (!adoptionClientForIdleCleanup) {
          releaseAdoptionClient()
        }
        const incumbentPid =
          adoptionClientForIdleCleanup?.getDaemonIdentity()?.pid ?? pidRecord?.pid
        const replacementLabel = stalePackagedBundle
          ? 'launched before the current app bundle was installed'
          : 'launched from a different app path'
        const { cleaned, busyClient } = await cleanupDaemonForProtocol(
          runtimeDir,
          PROTOCOL_VERSION,
          incumbentPid,
          {
            idleOnly: true,
            handoverDeadlineMs: tryLiveHandover ? recoveryDeadlineMs : undefined,
            ...(adoptionClientForIdleCleanup
              ? { existingClient: adoptionClientForIdleCleanup }
              : {}),
            ...(incumbentPid !== undefined ? { observedPid: incumbentPid } : {})
          }
        )
        if (!cleaned) {
          try {
            const handover = await tryLiveHandover?.({ incumbentPid, busyClient })
            if (handover?.status === 'handed-over') {
              return handover.handle
            }
            // Fall through only if the incumbent was proven exited before handover started; never overwrite a post-retirement staged owner.
            if (handover?.status !== 'incumbent-exited') {
              console.warn(
                `[daemon] Preserving daemon ${replacementLabel} because it is not idle or could not retire cleanly`
              )
              return await preserveDaemon()
            }
          } finally {
            busyClient?.disconnect()
          }
        }
        console.warn(
          stalePackagedBundle
            ? '[daemon] Replaced idle daemon launched before the current app bundle was installed'
            : '[daemon] Replaced idle daemon launched from a different app path'
        )
        // Never run unfenced killStaleDaemon() after idle retirement: a concurrent fresh daemon must be adopted, not killed.
        trackDaemonReplaced(stalePackagedBundle ? 'stale_bundle' : 'different_app_path', 0)
        return null
      }
      const attributionHealth = await getMacDaemonTccAttributionHealth(
        runtimeDir,
        socketPath,
        tokenPath
      )
      if (attributionHealth === 'severed') {
        // Preserve live or unverified sessions; users can explicitly restart from Manage Sessions.
        const liveSessionCount = await getAliveDaemonSessionCount(
          socketPath,
          tokenPath,
          recoveryDeadlineMs
        )
        if (liveSessionCount === 0) {
          console.warn(
            '[daemon] Replacing daemon whose macOS TCC attribution is severed (spawning app binary no longer exists)'
          )
          pendingReplacement = { reason: 'severed_tcc_attribution', liveSessionCount }
          confirmedReplacement = (await cleanupDaemonForProtocol(runtimeDir, PROTOCOL_VERSION))
            .cleaned
        } else {
          return preserveDaemon()
        }
      } else {
        return preserveDaemon()
      }
    }
  } else {
    // Health checks can time out on live daemons; ask for sessions before replacing.
    let liveSessionCount = await getAliveDaemonSessionCount(
      socketPath,
      tokenPath,
      recoveryDeadlineMs
    )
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
    // Replacement telemetry requires confirmation below; a cold start alone is insufficient.
    pendingReplacement = {
      reason: 'failed_health_check',
      liveSessionCount
    }
  }

  // Fence the incumbent by PID before launching a competing session host.
  releaseAdoptionClient()
  const killOutcome = await killStaleDaemon(runtimeDir, socketPath, tokenPath)
  if (killOutcome.liveOwnerSurvived) {
    // Preserve an unconfirmed live owner in degraded mode; fresh PTYs use the local provider.
    console.warn(
      '[daemon] DEGRADED MODE: adopting a daemon that could not be confirmed stopped. Existing sessions keep working; fresh terminals run on the local provider WITHOUT daemon persistence until you restart the daemon (Manage Sessions → Restart).'
    )
    try {
      return await preserveDaemon('degraded-new-pty-fallback')
    } catch {
      // Failed adoption leaves ownership unproven; abort replacement.
      throw new DaemonEndpointOwnershipError(
        'Daemon replacement aborted: the existing daemon could not be confirmed stopped'
      )
    }
  }
  confirmedReplacement = killOutcome.killed || confirmedReplacement
  // Confirmed specific causes outrank caller attribution, which outranks generic health-check failure.
  const identifiedReplacement =
    pendingReplacement &&
    confirmedReplacement &&
    pendingReplacement.reason !== 'failed_health_check'
      ? pendingReplacement
      : null
  if (identifiedReplacement) {
    trackDaemonReplaced(identifiedReplacement.reason, identifiedReplacement.liveSessionCount)
  } else if (attributedReason) {
    trackDaemonReplaced(attributedReason, 0)
  } else if (pendingReplacement && confirmedReplacement) {
    trackDaemonReplaced(pendingReplacement.reason, pendingReplacement.liveSessionCount)
  }
  return null
}
