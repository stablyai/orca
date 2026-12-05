import { lstat } from 'node:fs/promises'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { DaemonReplaceReason } from '../../../shared/telemetry/daemon-lifecycle-telemetry'
import { migrateLegacyDaemonScope } from '../process-scopes/daemon-cgroup-scope'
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
import { readDaemonPidRecordAsync } from '../endpoint/identity/daemon-endpoint-incarnation'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'
import { getDaemonPidPath, type DaemonProcessHandle } from './daemon-spawner'
import { killStaleDaemon } from './daemon-stale-kill'
import { getMacDaemonTccAttributionHealth } from '../permissions/daemon-tcc-attribution'
import { inspectDaemonHostImage } from '../executable-host/linux/daemon-host-image'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../endpoint/publication/daemon-endpoint-probe'

// Cap rapid hello-reset retries as well as elapsed time to prevent a hot loop.
export const WEDGED_DAEMON_GRACE_RETRIES = 11

export type DaemonLaunchPolicy = {
  macosLoginSessionWatch?: boolean
  startupTimeoutMs?: number
  spawnAdmission?: 'observe' | 'enforce'
  recycleStaleDaemonOnEveryPlatform?: boolean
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
  adoptedIdentity?: DaemonEndpointIdentity | null
  releaseAdoptionClient: () => void
  preserveDaemon: PreserveDaemon
  tryLiveHandover?: () => Promise<DaemonProcessHandle | null>
  launchNonce: string
}

async function preserveStaleBundle(
  options: ReplacementPreflightOptions
): Promise<DaemonProcessHandle | null> {
  const { runtimeDir, socketPath, preserveDaemon } = options
  try {
    return await preserveDaemon()
  } catch (error) {
    // A clean exit leaves the socket name for the next publisher to replace after its own probe.
    const missingPidRecord = await lstat(getDaemonPidPath(runtimeDir)).then(
      () => false,
      (failure: NodeJS.ErrnoException) => failure.code === 'ENOENT'
    )
    if (missingPidRecord && endpointIsProvenDead(await probeSocketConnect(socketPath))) {
      return null
    }
    throw new DaemonEndpointOwnershipError('Stale terminal daemon could not be safely replaced', {
      cause: error
    })
  }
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
    adoptedIdentity,
    releaseAdoptionClient,
    preserveDaemon,
    tryLiveHandover,
    launchNonce
  } = options
  const staleBundleOnly = attributedReason === 'stale_bundle'
  // Freshness must never enter the health-recovery path that can signal a live host.
  if (staleBundleOnly && !adoptedIdentity) {
    return preserveStaleBundle(options)
  }
  let pendingReplacement:
    | {
        reason: Parameters<typeof trackDaemonReplaced>[0]
        liveSessionCount: number | null
      }
    | undefined
  let confirmedReplacement = false
  const health = staleBundleOnly ? 'healthy' : await checkDaemonHealth(socketPath, tokenPath)
  if (health === 'healthy') {
    const pidRecord = await readDaemonPidRecordAsync(getDaemonPidPath(runtimeDir))
    const adoptedPidRecord =
      pidRecord &&
      adoptedIdentity &&
      pidRecord.pid === adoptedIdentity.pid &&
      pidRecord.startedAtMs === adoptedIdentity.startedAtMs &&
      pidRecord.launchNonce === adoptedIdentity.launchNonce
        ? pidRecord
        : null
    const scopeOwner = staleBundleOnly ? adoptedPidRecord : pidRecord
    if (scopeOwner && migrateLegacyDaemonScope(scopeOwner.pid, launchNonce)) {
      console.warn(
        `[daemon] Migrated adopted daemon PID ${scopeOwner.pid} out of legacy app scope into a durable scope`
      )
    }
    // Check image loss before path mismatch can preserve it as a normal target for fresh terminals.
    const hostImage = staleBundleOnly ? null : inspectDaemonHostImage(pidRecord)
    const resolverHealth =
      staleBundleOnly || hostImage?.verdict === 'severed'
        ? null
        : await getMacDaemonSystemResolverHealth(socketPath, tokenPath)
    if (hostImage?.verdict === 'severed') {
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
      const environment = getAppEnvironment()
      const identity = staleBundleOnly
        ? 'unknown'
        : await getDaemonLaunchIdentity(runtimeDir, socketPath, tokenPath, entryPath)
      const adoptedAppVersion = adoptedIdentity?.appVersion ?? adoptedPidRecord?.appVersion
      const stalePackagedBundle = staleBundleOnly
        ? adoptedAppVersion !== undefined && adoptedAppVersion !== environment.getVersion()
        : environment.isPackaged() &&
          (await isDaemonStaleForCurrentBundle(
            runtimeDir,
            socketPath,
            tokenPath,
            environment.getVersion()
          ))
      if (identity === 'mismatch' || stalePackagedBundle) {
        // Code freshness must not cost live PTYs; release our own adoption probe connection first
        // so the incumbent sees only cleanupDaemonForProtocol's client during shutdownIfIdle.
        releaseAdoptionClient()
        const replacementLabel = stalePackagedBundle
          ? 'launched before the current app bundle was installed'
          : 'launched from a different app path'
        const { cleaned } = await cleanupDaemonForProtocol(
          runtimeDir,
          PROTOCOL_VERSION,
          undefined,
          {
            idleOnly: true,
            expectedIdleOwner: adoptedIdentity ?? undefined
          }
        )
        if (!cleaned) {
          const handedOver = await tryLiveHandover?.()
          if (handedOver) {
            return handedOver
          }
          console.warn(
            `[daemon] Preserving daemon ${replacementLabel} because it is not idle or could not retire cleanly`
          )
          return staleBundleOnly ? preserveStaleBundle(options) : preserveDaemon()
        }
        console.warn(
          stalePackagedBundle
            ? '[daemon] Replaced idle daemon launched before the current app bundle was installed'
            : '[daemon] Replaced idle daemon launched from a different app path'
        )
        trackDaemonReplaced(stalePackagedBundle ? 'stale_bundle' : 'different_app_path', 0)
        return null
      }
      if (staleBundleOnly) {
        return preserveStaleBundle(options)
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
