import { dirname } from 'node:path'
import { DaemonClient } from '../transport/client/daemon-client'
import type { ExportHandoverStateResult } from '../protocol/daemon-handover-protocol'
import {
  PROTOCOL_VERSION,
  RUST_PTY_HANDOVER_PROTOCOL_VERSION
} from '../protocol/daemon-protocol-version'
import {
  classifyHandoverFailureDetail,
  describeHandoverDeclineReason,
  liveHandoverDeclineReason,
  logKeepingRunningDaemon
} from './daemon-live-handover-gate'
import {
  releaseDaemonAdoptionLease,
  takeDaemonAdoptionLeaseRelease
} from './daemon-endpoint-adoption'
import {
  abortExportedHandover,
  canHandOverWindowsSource,
  checkCanImportHandover,
  pruneStaleHandoverBundles,
  rebindCanonicalEndpoint,
  recoverAmbiguousSameProtocolHandover,
  removePathsBestEffort,
  requestHandoverImport,
  stagingEndpointsFor,
  trackHandover
} from './daemon-live-handover-rebind'
import type { DaemonProcessHandle } from './daemon-spawner'

export { liveHandoverDeclineReason }

const HANDOVER_CONNECT_TIMEOUT_MS = 5_000
const HANDOVER_RPC_TIMEOUT_MS = 15_000

export function createSameProtocolHandoverAttempt(
  params: Parameters<typeof trySameProtocolDaemonHandover>[0] & {
    leaseHandle: (handle: DaemonProcessHandle) => Promise<DaemonProcessHandle>
  }
): () => Promise<DaemonProcessHandle | null> {
  return async () => {
    const handle = await trySameProtocolDaemonHandover(params)
    if (!handle) {
      return null
    }
    const releaseStagingLease = takeDaemonAdoptionLeaseRelease(handle)
    try {
      return await params.leaseHandle(handle)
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
  launchStaged: StagedDaemonLaunchFn
}): Promise<DaemonProcessHandle | null> {
  const declineReason = await liveHandoverDeclineReason('same-protocol', {
    runtimeDir: params.runtimeDir,
    daemonPidPath: params.pidPath
  })
  if (declineReason) {
    logKeepingRunningDaemon(declineReason)
    return null
  }
  const protocolVersion = params.protocolVersion ?? PROTOCOL_VERSION
  if (protocolVersion < RUST_PTY_HANDOVER_PROTOCOL_VERSION) {
    logKeepingRunningDaemon(`protocol v${protocolVersion} does not support live handover`)
    return null
  }
  const { stagingSocket, stagingTokenPath, stagingPidPath, cleanupStaging } = stagingEndpointsFor(
    params.runtimeDir,
    params.socketPath
  )
  const canonicalTarget = {
    socketPath: params.socketPath,
    tokenPath: params.tokenPath,
    pidPath: params.pidPath
  }
  const incumbent = new DaemonClient({ ...canonicalTarget, protocolVersion })
  let stagedHandle: DaemonProcessHandle | null = null
  let stagedClient: DaemonClient | null = null
  let exportedBundlePath: string | null = null
  let importAmbiguous = false
  let incumbentRetired = false
  let rebound = false
  let stage: 'connect' | 'staged_launch' | 'export' | 'import' | 'rebind' = 'connect'

  try {
    await incumbent.ensureConnectedWithin(HANDOVER_CONNECT_TIMEOUT_MS)
    if (!canHandOverWindowsSource(incumbent)) {
      logKeepingRunningDaemon(describeHandoverDeclineReason('windows_host_job_unreleasable'))
      incumbent.disconnect()
      return null
    }
    stage = 'staged_launch'
    stagedHandle = await params.launchStaged(stagingSocket, stagingTokenPath, stagingPidPath)
    if (!stagedHandle) {
      logKeepingRunningDaemon('staged daemon failed to start')
      trackHandover('fallback_node', 'staged_launch_failed')
      await cleanupStaging()
      incumbent.disconnect()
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
      stagedClient.disconnect()
      incumbent.disconnect()
      releaseDaemonAdoptionLease(stagedHandle)
      await stagedHandle.shutdown().catch(() => {})
      await cleanupStaging()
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
    const failedNote = importOutcome.failedCount > 0 ? `, ${importOutcome.failedCount} failed` : ''
    console.warn(
      `[daemon] Live handover completed (${importOutcome.importedCount} session${importOutcome.importedCount === 1 ? '' : 's'} transferred cleanly to updated daemon${failedNote})`
    )
    return stagedHandle
  } catch (error) {
    // Ambiguous ack recovery: finish retiring incumbent and rebind if staged already adopted sessions.
    if (importAmbiguous && stagedClient && stagedHandle && !rebound) {
      const recoveredBundleDir = exportedBundlePath ? dirname(exportedBundlePath) : null
      try {
        if (
          await recoverAmbiguousSameProtocolHandover({
            incumbent,
            stagedClient,
            target: canonicalTarget,
            cleanupStaging,
            onIncumbentRetiring: () => {
              incumbentRetired = true
              exportedBundlePath = null
            }
          })
        ) {
          if (recoveredBundleDir) {
            await pruneStaleHandoverBundles(recoveredBundleDir)
          }
          return stagedHandle
        }
      } catch (recoveryError) {
        console.error('[daemon] Same-protocol handover recovery rebind failed:', recoveryError)
      }
    }
    await abortExportedHandover(incumbent, exportedBundlePath, importAmbiguous)
    incumbent.disconnect()
    stagedClient?.disconnect()
    releaseDaemonAdoptionLease(stagedHandle)
    if (stagedHandle && !rebound && !incumbentRetired && !importAmbiguous) {
      await stagedHandle.shutdown().catch(() => {})
    }
    if (!incumbentRetired && !importAmbiguous) {
      await cleanupStaging()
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
  legacy: {
    protocolVersion: number
    socketPath: string
    tokenPath: string
    pidPath: string
  }
  current: {
    protocolVersion: number
    socketPath: string
    tokenPath: string
  }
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
    await legacyClient.request('completeHandoverRetirement', undefined, 5_000).catch(() => {})
    await removePathsBestEffort([
      params.legacy.pidPath,
      params.legacy.tokenPath,
      ...(process.platform !== 'win32' && dirname(params.legacy.socketPath)
        ? [params.legacy.socketPath]
        : [])
    ])
    trackHandover('handover_succeeded')
    const failedNote = importOutcome.failedCount > 0 ? `, ${importOutcome.failedCount} failed` : ''
    console.warn(
      `[daemon] Cross-protocol live handover v${params.legacy.protocolVersion} -> v${params.current.protocolVersion} completed (${importOutcome.importedCount} session${importOutcome.importedCount === 1 ? '' : 's'} migrated${failedNote})`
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
