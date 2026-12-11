import { rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { automaticWorkMarkerPathFor } from '../admission/automatic-work-run-marker-store'
import { legacyRestoreRecordsPathFor } from '../admission/legacy-restore-records'
import { DaemonClient } from '../transport/client/daemon-client'
import type {
  CompleteHandoverRetirementResult,
  ExportHandoverStateResult
} from '../protocol/daemon-handover-protocol'
import {
  PROTOCOL_VERSION,
  RUST_PTY_HANDOVER_PROTOCOL_VERSION
} from '../protocol/daemon-protocol-version'
import { trackRustNativeDaemonLaunch } from '../../telemetry/rust-native-daemon-telemetry'
import {
  describeHandoverDeclineReason,
  liveHandoverDeclineReason,
  logKeepingRunningDaemon
} from './daemon-live-handover-gate'
import { rebindCanonicalEndpoint, stagingEndpointsFor } from './daemon-live-handover-rebind'
import type { DaemonProcessHandle } from './daemon-spawner'

export { liveHandoverDeclineReason }

const HANDOVER_CONNECT_TIMEOUT_MS = 3_000
const HANDOVER_RPC_TIMEOUT_MS = 10_000

function trackHandover(outcome: 'handover_succeeded' | 'fallback_node'): void {
  trackRustNativeDaemonLaunch({
    daemon: 'terminal_host',
    outcome,
    reason: outcome === 'handover_succeeded' ? 'ok' : 'handover_failed'
  })
}

export function createSameProtocolHandoverAttempt(params: {
  runtimeDir: string
  socketPath: string
  tokenPath: string
  pidPath: string
  launchStaged: StagedDaemonLaunchFn
  leaseHandle: (handle: DaemonProcessHandle) => Promise<DaemonProcessHandle>
}): () => Promise<DaemonProcessHandle | null> {
  return async () => {
    const handle = await trySameProtocolDaemonHandover(params)
    return handle ? params.leaseHandle(handle) : null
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
  const declineReason = liveHandoverDeclineReason('same-protocol')
  if (declineReason) {
    logKeepingRunningDaemon(declineReason)
    return null
  }
  const protocolVersion = params.protocolVersion ?? PROTOCOL_VERSION
  if (protocolVersion < RUST_PTY_HANDOVER_PROTOCOL_VERSION) {
    logKeepingRunningDaemon(`protocol v${protocolVersion} does not support live handover`)
    return null
  }
  const { stagingSocket, stagingTokenPath, stagingPidPath } = stagingEndpointsFor(
    params.runtimeDir,
    params.socketPath
  )
  const stagingMarkerPath = automaticWorkMarkerPathFor(stagingPidPath)
  const stagingLegacyRestorePath = legacyRestoreRecordsPathFor(stagingMarkerPath)
  const cleanupStaging = async (): Promise<void> => {
    if (process.platform !== 'win32') {
      await rm(stagingSocket, { force: true }).catch(() => {})
    }
    await rm(stagingTokenPath, { force: true }).catch(() => {})
    await rm(stagingPidPath, { force: true }).catch(() => {})
    await rm(stagingMarkerPath, { force: true }).catch(() => {})
    await rm(stagingLegacyRestorePath, { force: true }).catch(() => {})
  }

  const incumbent = new DaemonClient({
    socketPath: params.socketPath,
    tokenPath: params.tokenPath,
    protocolVersion
  })
  let stagedHandle: DaemonProcessHandle | null = null
  let stagedClient: DaemonClient | null = null
  let exportedBundlePath: string | null = null
  let importDispatched = false
  let incumbentRetired = false
  let rebound = false

  try {
    await incumbent.ensureConnectedWithin(HANDOVER_CONNECT_TIMEOUT_MS)
    stagedHandle = await params.launchStaged(stagingSocket, stagingTokenPath, stagingPidPath)
    if (!stagedHandle) {
      logKeepingRunningDaemon('staged daemon failed to start')
      trackHandover('fallback_node')
      await cleanupStaging()
      incumbent.disconnect()
      return null
    }
    stagedClient = new DaemonClient({
      socketPath: stagingSocket,
      tokenPath: stagingTokenPath,
      protocolVersion
    })
    await stagedClient.ensureConnectedWithin(HANDOVER_CONNECT_TIMEOUT_MS)

    const exported = await incumbent.request<ExportHandoverStateResult>(
      'exportHandoverState',
      undefined,
      HANDOVER_RPC_TIMEOUT_MS
    )
    if (!exported || !exported.ok) {
      logKeepingRunningDaemon(describeHandoverDeclineReason(exported?.reason))
      if (exported?.reason === 'session_export_incomplete') {
        trackHandover('fallback_node')
      }
      stagedClient.disconnect()
      incumbent.disconnect()
      await stagedHandle.shutdown().catch(() => {})
      await cleanupStaging()
      return null
    }
    exportedBundlePath = exported.bundlePath

    importDispatched = true
    await stagedClient.request<{ ok: true; importedCount: number }>(
      'importHandoverState',
      {
        bundlePath: exported.bundlePath,
        rustHostEndpoint: exported.rustHostEndpoint
      },
      HANDOVER_RPC_TIMEOUT_MS
    )
    exportedBundlePath = null

    incumbentRetired = true
    await incumbent.request('completeHandoverRetirement', undefined, 5_000).catch(() => {})
    incumbent.disconnect()

    await rebindCanonicalEndpoint(stagedClient, {
      socketPath: params.socketPath,
      tokenPath: params.tokenPath,
      pidPath: params.pidPath
    })
    rebound = true
    await cleanupStaging()
    stagedClient.disconnect()
    trackHandover('handover_succeeded')
    console.warn(
      `[daemon] Live handover completed (${exported.exportedCount} session${exported.exportedCount === 1 ? '' : 's'} transferred cleanly to updated daemon)`
    )
    return stagedHandle
  } catch (error) {
    // Ambiguous ack recovery: if the staged daemon already adopted sessions, finish retiring
    // incumbent and rebind so PTYs are never stranded on a staging socket.
    if (importDispatched && stagedClient && stagedHandle && !rebound) {
      const idleCheck = await stagedClient
        .request<{ retiring?: boolean }>('shutdownIfIdle', undefined, 2_000)
        .catch(() => null)
      if (idleCheck?.retiring !== true) {
        try {
          incumbentRetired = true
          await incumbent.request('completeHandoverRetirement', undefined, 3_000).catch(() => {})
          incumbent.disconnect()
          await rebindCanonicalEndpoint(stagedClient, {
            socketPath: params.socketPath,
            tokenPath: params.tokenPath,
            pidPath: params.pidPath
          })
          await cleanupStaging()
          stagedClient.disconnect()
          trackHandover('handover_succeeded')
          return stagedHandle
        } catch (recoveryError) {
          console.error('[daemon] Same-protocol handover recovery rebind failed:', recoveryError)
        }
      }
    }
    if (exportedBundlePath) {
      await incumbent.request('abortHandoverState', undefined, 3_000).catch(() => {})
      await rm(exportedBundlePath, { force: true }).catch(() => {})
    }
    incumbent.disconnect()
    stagedClient?.disconnect()
    if (stagedHandle && !rebound && !incumbentRetired) {
      await stagedHandle.shutdown().catch(() => {})
    }
    if (!incumbentRetired) {
      await cleanupStaging()
    }
    const detail = error instanceof Error ? error.message : String(error)
    logKeepingRunningDaemon(detail)
    trackHandover('fallback_node')
    return null
  }
}

export type CrossProtocolHandoverResult = 'retired' | 'kept-for-chats' | 'skipped'

/**
 * Transfers all live Rust-backed PTY sessions from an older-protocol daemon (`>= v69`) directly
 * into the already-running current-protocol daemon and retires the legacy daemon cleanly unless
 * live chat relays keep it running until they drain.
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
}): Promise<CrossProtocolHandoverResult> {
  const declineReason = liveHandoverDeclineReason('cross-protocol')
  if (declineReason) {
    logKeepingRunningDaemon(declineReason)
    return 'skipped'
  }
  if (
    params.legacy.protocolVersion < RUST_PTY_HANDOVER_PROTOCOL_VERSION ||
    params.current.protocolVersion < RUST_PTY_HANDOVER_PROTOCOL_VERSION
  ) {
    return 'skipped'
  }
  const legacyClient = new DaemonClient({
    socketPath: params.legacy.socketPath,
    tokenPath: params.legacy.tokenPath,
    protocolVersion: params.legacy.protocolVersion
  })
  const currentClient = new DaemonClient({
    socketPath: params.current.socketPath,
    tokenPath: params.current.tokenPath,
    protocolVersion: params.current.protocolVersion
  })
  let exportedBundlePath: string | null = null
  try {
    await Promise.all([
      legacyClient.ensureConnectedWithin(HANDOVER_CONNECT_TIMEOUT_MS),
      currentClient.ensureConnectedWithin(HANDOVER_CONNECT_TIMEOUT_MS)
    ])
    const exported = await legacyClient.request<ExportHandoverStateResult>(
      'exportHandoverState',
      undefined,
      HANDOVER_RPC_TIMEOUT_MS
    )
    if (!exported || !exported.ok) {
      logKeepingRunningDaemon(describeHandoverDeclineReason(exported?.reason))
      if (exported?.reason === 'session_export_incomplete') {
        trackHandover('fallback_node')
      }
      return 'skipped'
    }
    exportedBundlePath = exported.bundlePath
    await currentClient.request<{ ok: true; importedCount: number }>(
      'importHandoverState',
      {
        bundlePath: exported.bundlePath,
        rustHostEndpoint: exported.rustHostEndpoint
      },
      HANDOVER_RPC_TIMEOUT_MS
    )
    exportedBundlePath = null
    const retirement = await legacyClient
      .request<CompleteHandoverRetirementResult>('completeHandoverRetirement', undefined, 5_000)
      .catch(() => null)
    const retired = retirement?.retiring === true
    if (retired) {
      // Best-effort cleanup of retired legacy endpoint files; ignore if already removed.
      await rm(params.legacy.pidPath, { force: true }).catch(() => {})
      await rm(params.legacy.tokenPath, { force: true }).catch(() => {})
      if (process.platform !== 'win32' && dirname(params.legacy.socketPath)) {
        await rm(params.legacy.socketPath, { force: true }).catch(() => {})
      }
    }
    trackHandover('handover_succeeded')
    const suffix = retired
      ? ''
      : retirement?.keptForChats
        ? '; keeping legacy daemon for live chats'
        : '; keeping legacy daemon (retirement unconfirmed)'
    console.warn(
      `[daemon] Cross-protocol live handover v${params.legacy.protocolVersion} -> v${params.current.protocolVersion} completed (${exported.exportedCount} session${exported.exportedCount === 1 ? '' : 's'} migrated${suffix})`
    )
    return retired ? 'retired' : 'kept-for-chats'
  } catch (error) {
    if (exportedBundlePath) {
      await legacyClient.request('abortHandoverState', undefined, 3_000).catch(() => {})
      await rm(exportedBundlePath, { force: true }).catch(() => {})
    }
    trackHandover('fallback_node')
    console.warn(
      `[daemon] Cross-protocol live handover v${params.legacy.protocolVersion} -> v${params.current.protocolVersion} skipped:`,
      error
    )
    return 'skipped'
  } finally {
    legacyClient.disconnect()
    currentClient.disconnect()
  }
}
