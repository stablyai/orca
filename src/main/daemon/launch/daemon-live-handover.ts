import { dirname, relative } from 'node:path'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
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
import * as adoption from './daemon-endpoint-adoption'
import {
  abortExportedHandover,
  canHandOverWindowsSource,
  checkCanImportHandover,
  rebindCanonicalEndpoint,
  reportHandoverSucceeded,
  requestHandoverImport,
  retireLegacyHandoverSource,
  sameProtocolIncumbentDeclineReason,
  stagingEndpointsFor,
  trackHandover,
  tryRecoverAmbiguousSameProtocolHandover
} from './daemon-live-handover-rebind'
import type { DaemonProcessHandle } from './daemon-spawner'

export { liveHandoverDeclineReason, type LiveHandoverAttemptResult }

const timeouts = { connectTimeoutMs: 5_000, rpcTimeoutMs: 15_000 }
const INCUMBENT_EXIT_DRAIN_WAIT_MS = 2_500

export function createSameProtocolHandoverAttempt(
  params: Omit<
    Parameters<typeof trySameProtocolDaemonHandover>[0],
    'incumbentIdentity' | 'onIncumbentExitedBeforeConnect'
  > & { leaseHandle: (handle: DaemonProcessHandle) => Promise<DaemonProcessHandle> }
): (identity: DaemonEndpointIdentity) => Promise<LiveHandoverAttemptResult> {
  return async (identity) => {
    let incumbentExited = false
    const handle = await trySameProtocolDaemonHandover({
      ...params,
      incumbentIdentity: identity,
      onIncumbentExitedBeforeConnect: () => {
        incumbentExited = true
      }
    })
    if (!handle) {
      return incumbentExited ? { status: 'incumbent-exited' } : { status: 'declined' }
    }
    const releaseStagingLease = adoption.takeDaemonAdoptionLeaseRelease(handle)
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
  incumbentIdentity?: DaemonEndpointIdentity
  onIncumbentExitedBeforeConnect?: () => void
  launchStaged: StagedDaemonLaunchFn
}): Promise<DaemonProcessHandle | null> {
  const { runtimeDir, socketPath, tokenPath, pidPath } = params
  const confirmIncumbentExited = (): Promise<boolean> =>
    confirmHandoverIncumbentExited({
      socketPath,
      pidPath,
      incumbentPid: params.incumbentIdentity?.pid,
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
    adoption.releaseDaemonAdoptionLease(stagedHandle)
    if (shutdownStaged) {
      await stagedHandle?.shutdown().catch(() => {})
      await cleanupStaging()
    }
  }

  try {
    await incumbent.ensureConnectedWithin(timeouts.connectTimeoutMs)
    incumbentConnected = true
    const connectedDecline = sameProtocolIncumbentDeclineReason(incumbent, params.incumbentIdentity)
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
    await stagedClient.ensureConnectedWithin(timeouts.connectTimeoutMs)

    stage = 'export'
    const exported = await incumbent.request<ExportHandoverStateResult>(
      'exportHandoverState',
      undefined,
      timeouts.rpcTimeoutMs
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
    const importOutcome = await requestHandoverImport(stagedClient, exported, timeouts)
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
    reportHandoverSucceeded(importOutcome)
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
  onImported?: (launchNonce: string) => void
  legacy: { protocolVersion: number; socketPath: string; tokenPath: string; pidPath: string }
  current: { protocolVersion: number; socketPath: string; tokenPath: string }
}): Promise<'retired' | 'retained' | 'unknown' | 'skipped'> {
  const { legacy, current } = params
  const declineReason = await liveHandoverDeclineReason('cross-protocol', {
    runtimeDir: dirname(legacy.tokenPath),
    daemonPidPath: legacy.pidPath
  })
  if (
    !Number.isSafeInteger(current.protocolVersion) ||
    current.protocolVersion <= legacy.protocolVersion ||
    !relative(current.socketPath, legacy.socketPath) ||
    !relative(current.tokenPath, legacy.tokenPath) ||
    legacy.protocolVersion < RUST_PTY_HANDOVER_PROTOCOL_VERSION
  ) {
    return 'skipped'
  }
  const decline = (reason: string) => (logKeepingRunningDaemon(reason), 'skipped' as const)
  const legacyClient = new DaemonClient(legacy)
  const currentClient = new DaemonClient(current)
  let exportedBundlePath: string | null = null
  let keepExportedBundle = false
  let stage: 'connect' | 'export' | 'import' = 'connect'
  try {
    await Promise.all([
      legacyClient.ensureConnectedWithin(timeouts.connectTimeoutMs),
      declineReason ? undefined : currentClient.ensureConnectedWithin(timeouts.connectTimeoutMs)
    ])
    if (legacyClient.getDaemonIdentity()?.retainedForChats) {
      return 'retained'
    }
    const skip =
      declineReason ??
      (!canHandOverWindowsSource(legacyClient)
        ? describeHandoverDeclineReason('windows_host_job_unreleasable')
        : null)
    if (skip) {
      return decline(skip)
    }
    stage = 'export'
    const canImport = await checkCanImportHandover(currentClient)
    if (!canImport?.ok) {
      return decline(describeHandoverDeclineReason(canImport?.reason))
    }
    const launchNonce = legacyClient.getDaemonIdentity()?.launchNonce
    const exported = await legacyClient.request<ExportHandoverStateResult>(
      'exportHandoverState',
      { targetProtocolVersion: current.protocolVersion },
      timeouts.rpcTimeoutMs
    )
    if (!exported?.ok) {
      if (exported?.reason === 'session_export_incomplete') {
        trackHandover('fallback_node', 'export_incomplete')
      }
      return decline(describeHandoverDeclineReason(exported?.reason))
    }
    exportedBundlePath = exported.bundlePath
    stage = 'import'
    const importOutcome = await requestHandoverImport(currentClient, exported, timeouts)
    if (importOutcome.status !== 'imported') {
      keepExportedBundle = importOutcome.status === 'ambiguous'
      throw importOutcome.error
    }
    exportedBundlePath = null
    if (launchNonce) {
      params.onImported?.(launchNonce)
    }
    const status = await retireLegacyHandoverSource(legacyClient, legacy, launchNonce)
    const versions = { fromVersion: legacy.protocolVersion, toVersion: current.protocolVersion }
    reportHandoverSucceeded(importOutcome, versions)
    return status
  } catch (error) {
    await abortExportedHandover(legacyClient, exportedBundlePath, keepExportedBundle)
    const detail = classifyHandoverFailureDetail(error, stage)
    // Pre-claim private_host_active from older targets lacking canImportHandover (or a TOCTOU race) is an expected decline.
    if (stage === 'import' && !keepExportedBundle && detail === 'private_host_active') {
      return decline(describeHandoverDeclineReason('private_host_active'))
    }
    trackHandover('fallback_node', detail)
    console.warn(
      `[daemon] Cross-protocol live handover v${legacy.protocolVersion} -> v${current.protocolVersion} skipped:`,
      error
    )
    return 'skipped'
  } finally {
    legacyClient.disconnect()
    currentClient.disconnect()
  }
}
