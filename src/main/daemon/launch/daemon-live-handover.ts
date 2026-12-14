import { dirname } from 'node:path'
import { DaemonClient } from '../transport/client/daemon-client'
import type { ExportHandoverStateResult } from '../protocol/daemon-handover-protocol'
import {
  PROTOCOL_VERSION,
  RUST_PTY_HANDOVER_PROTOCOL_VERSION
} from '../protocol/daemon-protocol-version'
import {
  classifyHandoverFailureDetail,
  confirmHandoverIncumbentExited,
  describeHandoverDeclineReason,
  liveHandoverDeclineReason,
  logKeepingRunningDaemon,
  type LiveHandoverAttemptResult
} from './daemon-live-handover-gate'
import {
  releaseDaemonAdoptionLease,
  takeDaemonAdoptionLeaseRelease
} from './daemon-endpoint-adoption'
import {
  abortExportedHandover,
  canHandOverWindowsSource,
  checkCanImportHandover,
  rebindCanonicalEndpoint,
  requestHandoverImport,
  retireLegacyHandoverSource,
  sameProtocolIncumbentDeclineReason,
  stagingEndpointsFor,
  trackHandover,
  tryRecoverAmbiguousSameProtocolHandover
} from './daemon-live-handover-rebind'
import type { DaemonProcessHandle } from './daemon-spawner'

export { liveHandoverDeclineReason, type LiveHandoverAttemptResult }

const HANDOVER_CONNECT_TIMEOUT_MS = 5_000
const HANDOVER_RPC_TIMEOUT_MS = 15_000
const INCUMBENT_EXIT_DRAIN_WAIT_MS = 2_500

export function createSameProtocolHandoverAttempt(
  params: Omit<
    Parameters<typeof trySameProtocolDaemonHandover>[0],
    'incumbentPid' | 'onIncumbentExitedBeforeConnect'
  > & { leaseHandle: (handle: DaemonProcessHandle) => Promise<DaemonProcessHandle> }
): (options?: { incumbentPid?: number }) => Promise<LiveHandoverAttemptResult> {
  return async (options) => {
    let incumbentExited = false
    const handle = await trySameProtocolDaemonHandover({
      ...params,
      ...(options?.incumbentPid !== undefined ? { incumbentPid: options.incumbentPid } : {}),
      onIncumbentExitedBeforeConnect: () => {
        incumbentExited = true
      }
    })
    if (!handle) {
      return incumbentExited ? { status: 'incumbent-exited' } : { status: 'declined' }
    }
    const releaseStagingLease = takeDaemonAdoptionLeaseRelease(handle)
    try {
      return { status: 'handed-over', handle: await params.leaseHandle(handle) }
    } finally {
      releaseStagingLease?.()
    }
  }
}

export type StagedDaemonLaunchFn = (
  stagingSocketPath: string,
  stagingTokenPath: string,
  stagingPidPath: string
) => Promise<DaemonProcessHandle | null>

/**
 * Moves all live Rust-backed PTY sessions from a stale same-protocol daemon into a freshly
 * staged daemon from the current bundle, retires the stale daemon cleanly, and rebinds the
 * canonical endpoint. Returns null if handover cannot complete safely (leaving incumbent intact).
 */
export async function trySameProtocolDaemonHandover(params: {
  runtimeDir: string
  socketPath: string
  tokenPath: string
  pidPath: string
  protocolVersion?: number
  incumbentPid?: number
  onIncumbentExitedBeforeConnect?: () => void
  launchStaged: StagedDaemonLaunchFn
}): Promise<DaemonProcessHandle | null> {
  const { runtimeDir, socketPath, tokenPath, pidPath } = params
  const confirmIncumbentExited = (): Promise<boolean> =>
    confirmHandoverIncumbentExited({
      socketPath,
      pidPath,
      incumbentPid: params.incumbentPid,
      timeoutMs: INCUMBENT_EXIT_DRAIN_WAIT_MS,
      onExited: params.onIncumbentExitedBeforeConnect
    })
  const declineReason = await liveHandoverDeclineReason('same-protocol', {
    runtimeDir,
    daemonPidPath: pidPath
  })
  if (declineReason) {
    // On Linux, an idle daemon that already retired unlinks its PID/host files, causing a scope decline before connect.
    if (!(await confirmIncumbentExited())) {
      logKeepingRunningDaemon(declineReason)
    }
    return null
  }
  const protocolVersion = params.protocolVersion ?? PROTOCOL_VERSION
  if (protocolVersion < RUST_PTY_HANDOVER_PROTOCOL_VERSION) {
    logKeepingRunningDaemon(`protocol v${protocolVersion} does not support live handover`)
    return null
  }
  const { stagingSocket, stagingTokenPath, stagingPidPath, cleanupStaging } = stagingEndpointsFor(
    runtimeDir,
    socketPath
  )
  const canonicalTarget = { socketPath, tokenPath, pidPath }
  const incumbent = new DaemonClient({ ...canonicalTarget, protocolVersion })
  let stagedHandle: DaemonProcessHandle | null = null
  let stagedClient: DaemonClient | null = null
  let exportedBundlePath: string | null = null
  let importAmbiguous = false
  let incumbentRetired = false
  let rebound = false
  let incumbentConnected = false
  let stage: 'connect' | 'staged_launch' | 'export' | 'import' | 'rebind' = 'connect'

  const abortStaged = async (shutdownStaged = true): Promise<void> => {
    incumbent.disconnect()
    stagedClient?.disconnect()
    releaseDaemonAdoptionLease(stagedHandle)
    if (shutdownStaged) {
      await stagedHandle?.shutdown().catch(() => {})
      await cleanupStaging()
    }
  }

  try {
    await incumbent.ensureConnectedWithin(HANDOVER_CONNECT_TIMEOUT_MS)
    incumbentConnected = true
    const connectedDecline = sameProtocolIncumbentDeclineReason(incumbent, params.incumbentPid)
    if (connectedDecline) {
      logKeepingRunningDaemon(describeHandoverDeclineReason(connectedDecline))
      incumbent.disconnect()
      return null
    }
    stage = 'staged_launch'
    stagedHandle = await params.launchStaged(stagingSocket, stagingTokenPath, stagingPidPath)
    if (!stagedHandle) {
      logKeepingRunningDaemon('staged daemon failed to start')
      trackHandover('fallback_node', 'staged_launch_failed')
      await abortStaged()
      return null
    }
    stage = 'connect'
    stagedClient = new DaemonClient({
      socketPath: stagingSocket,
      tokenPath: stagingTokenPath,
      protocolVersion
    })
    await stagedClient.ensureConnectedWithin(HANDOVER_CONNECT_TIMEOUT_MS)

    stage = 'export'
    const exported = await incumbent.request<ExportHandoverStateResult>(
      'exportHandoverState',
      undefined,
      HANDOVER_RPC_TIMEOUT_MS
    )
    if (!exported?.ok) {
      logKeepingRunningDaemon(describeHandoverDeclineReason(exported?.reason))
      if (exported?.reason === 'session_export_incomplete') {
        trackHandover('fallback_node', 'export_incomplete')
      }
      await abortStaged()
      return null
    }
    exportedBundlePath = exported.bundlePath

    stage = 'import'
    const importOutcome = await requestHandoverImport(stagedClient, exported, {
      connectTimeoutMs: HANDOVER_CONNECT_TIMEOUT_MS,
      rpcTimeoutMs: HANDOVER_RPC_TIMEOUT_MS
    })
    if (importOutcome.status !== 'imported') {
      importAmbiguous = importOutcome.status === 'ambiguous'
      throw importOutcome.error
    }
    exportedBundlePath = null

    incumbentRetired = true
    await incumbent.request('completeHandoverRetirement', undefined, 5_000).catch(() => {})
    incumbent.disconnect()

    stage = 'rebind'
    await rebindCanonicalEndpoint(stagedClient, canonicalTarget)
    rebound = true
    await cleanupStaging()
    stagedClient.disconnect()
    trackHandover('handover_succeeded')
    const { importedCount, failedCount } = importOutcome
    console.warn(
      `[daemon] Live handover completed (${importedCount} session${importedCount === 1 ? '' : 's'} transferred cleanly to updated daemon${failedCount > 0 ? `, ${failedCount} failed` : ''})`
    )
    return stagedHandle
  } catch (error) {
    // Ambiguous ack recovery: finish retiring incumbent and rebind if staged already adopted sessions.
    if (
      importAmbiguous &&
      stagedClient &&
      stagedHandle &&
      !rebound &&
      (await tryRecoverAmbiguousSameProtocolHandover({
        incumbent,
        stagedClient,
        target: canonicalTarget,
        cleanupStaging,
        exportedBundlePath,
        onIncumbentRetiring: () => {
          incumbentRetired = true
          exportedBundlePath = null
        }
      }))
    ) {
      return stagedHandle
    }
    await abortExportedHandover(incumbent, exportedBundlePath, importAmbiguous)
    await abortStaged(!rebound && !incumbentRetired && !importAmbiguous)
    if (!incumbentConnected && (await confirmIncumbentExited())) {
      return null
    }
    logKeepingRunningDaemon(error instanceof Error ? error.message : String(error))
    trackHandover('fallback_node', classifyHandoverFailureDetail(error, stage))
    return null
  }
}

/**
 * Transfers all live Rust-backed PTY sessions from an older-protocol daemon (`>= v69`) directly
 * into the already-running current-protocol daemon and retires the legacy daemon cleanly.
 */
export async function tryCrossProtocolDaemonHandover(params: {
  legacy: { protocolVersion: number; socketPath: string; tokenPath: string; pidPath: string }
  current: { protocolVersion: number; socketPath: string; tokenPath: string }
}): Promise<boolean> {
  const declineReason = await liveHandoverDeclineReason('cross-protocol', {
    runtimeDir: dirname(params.legacy.tokenPath),
    daemonPidPath: params.legacy.pidPath
  })
  if (declineReason) {
    logKeepingRunningDaemon(declineReason)
    return false
  }
  if (
    Math.min(params.legacy.protocolVersion, params.current.protocolVersion) <
    RUST_PTY_HANDOVER_PROTOCOL_VERSION
  ) {
    return false
  }
  const legacyClient = new DaemonClient(params.legacy)
  const currentClient = new DaemonClient(params.current)
  let exportedBundlePath: string | null = null
  let keepExportedBundle = false
  let stage: 'connect' | 'export' | 'import' = 'connect'
  try {
    await Promise.all([
      legacyClient.ensureConnectedWithin(HANDOVER_CONNECT_TIMEOUT_MS),
      currentClient.ensureConnectedWithin(HANDOVER_CONNECT_TIMEOUT_MS)
    ])
    if (!canHandOverWindowsSource(legacyClient)) {
      logKeepingRunningDaemon(describeHandoverDeclineReason('windows_host_job_unreleasable'))
      return false
    }
    stage = 'export'
    const canImport = await checkCanImportHandover(currentClient)
    if (!canImport?.ok) {
      logKeepingRunningDaemon(describeHandoverDeclineReason(canImport?.reason))
      return false
    }
    const exported = await legacyClient.request<ExportHandoverStateResult>(
      'exportHandoverState',
      undefined,
      HANDOVER_RPC_TIMEOUT_MS
    )
    if (!exported?.ok) {
      logKeepingRunningDaemon(describeHandoverDeclineReason(exported?.reason))
      if (exported?.reason === 'session_export_incomplete') {
        trackHandover('fallback_node', 'export_incomplete')
      }
      return false
    }
    exportedBundlePath = exported.bundlePath
    stage = 'import'
    const importOutcome = await requestHandoverImport(currentClient, exported, {
      connectTimeoutMs: HANDOVER_CONNECT_TIMEOUT_MS,
      rpcTimeoutMs: HANDOVER_RPC_TIMEOUT_MS
    })
    if (importOutcome.status !== 'imported') {
      keepExportedBundle = importOutcome.status === 'ambiguous'
      throw importOutcome.error
    }
    exportedBundlePath = null
    await retireLegacyHandoverSource(legacyClient, params.legacy)
    trackHandover('handover_succeeded')
    const { importedCount, failedCount } = importOutcome
    console.warn(
      `[daemon] Cross-protocol live handover v${params.legacy.protocolVersion} -> v${params.current.protocolVersion} completed (${importedCount} session${importedCount === 1 ? '' : 's'} migrated${failedCount > 0 ? `, ${failedCount} failed` : ''})`
    )
    return true
  } catch (error) {
    await abortExportedHandover(legacyClient, exportedBundlePath, keepExportedBundle)
    const detail = classifyHandoverFailureDetail(error, stage)
    // Pre-claim private_host_active from older targets lacking canImportHandover (or a TOCTOU race) is an expected decline.
    if (stage === 'import' && !keepExportedBundle && detail === 'private_host_active') {
      logKeepingRunningDaemon(describeHandoverDeclineReason('private_host_active'))
      return false
    }
    trackHandover('fallback_node', detail)
    console.warn(
      `[daemon] Cross-protocol live handover v${params.legacy.protocolVersion} -> v${params.current.protocolVersion} skipped:`,
      error
    )
    return false
  } finally {
    legacyClient.disconnect()
    currentClient.disconnect()
  }
}
