import { dirname, relative } from 'node:path'
import type { ExportHandoverStateResult } from '../protocol/daemon-handover-protocol'
import { RUST_PTY_HANDOVER_PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { DaemonClient } from '../transport/client/daemon-client'
import {
  classifyHandoverFailureDetail,
  describeHandoverDeclineReason,
  liveHandoverDeclineReason,
  logKeepingRunningDaemon
} from './daemon-live-handover-gate'
import {
  abortExportedHandover,
  canHandOverWindowsSource,
  checkCanImportHandover,
  reportHandoverSucceeded,
  requestHandoverImport,
  retireLegacyHandoverSource,
  trackHandover
} from './daemon-live-handover-rebind'

const timeouts = { connectTimeoutMs: 5_000, rpcTimeoutMs: 15_000 }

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
