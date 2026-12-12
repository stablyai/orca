import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { RustNativeDaemonLaunchDetail } from '../../../shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'
import { trackRustNativeDaemonLaunch } from '../../telemetry/rust-native-daemon-telemetry'
import { isUnknownRequestTypeError } from '../endpoint/identity/daemon-endpoint-errors'
import type { CanImportHandoverResult } from '../protocol/daemon-handover-protocol'
import type { DaemonClient } from '../transport/client/daemon-client'
import { automaticWorkMarkerPathFor } from '../admission/automatic-work-run-marker-store'
import { legacyRestoreRecordsPathFor } from '../admission/legacy-restore-records'
import { resolveDaemonUnixSocketPath } from '../endpoint/publication/daemon-socket-endpoint-path'

const REBIND_TIMEOUT_MS = 8_000
const REBIND_RETRY_MS = 40
const IMPORT_DRAIN_WAIT_MS = 3_000
const IMPORT_DRAIN_POLL_MS = 100

export function trackHandover(
  outcome: 'handover_succeeded' | 'fallback_node',
  detail?: RustNativeDaemonLaunchDetail
): void {
  trackRustNativeDaemonLaunch({
    daemon: 'terminal_host',
    outcome,
    reason: outcome === 'handover_succeeded' ? 'ok' : 'handover_failed',
    ...(detail ? { detail } : {})
  })
}

export function canHandOverWindowsSource(
  client: Pick<DaemonClient, 'getDaemonIdentity'>,
  platform: NodeJS.Platform = process.platform
): boolean {
  return platform !== 'win32' || client.getDaemonIdentity()?.windowsReleasableHostJob === true
}

export async function checkCanImportHandover(
  client: Pick<DaemonClient, 'request'>
): Promise<CanImportHandoverResult> {
  try {
    return await client.request<CanImportHandoverResult>('canImportHandover', undefined, 3_000)
  } catch (error) {
    if (isUnknownRequestTypeError(error)) {
      return { ok: true }
    }
    throw error
  }
}

export function removePathsBestEffort(paths: readonly string[]): Promise<void[]> {
  return Promise.all(paths.map((p) => rm(p, { force: true }).catch(() => {})))
}

export function stagingEndpointsFor(runtimeDir: string, socketPath: string) {
  const shortId = randomBytes(4).toString('hex')
  const stagingSocket =
    process.platform === 'win32'
      ? `${socketPath}-ho-${shortId}`
      : resolveDaemonUnixSocketPath(runtimeDir, `.ho-${shortId}.sock`)
  const stagingTokenPath = join(runtimeDir, `.ho-${shortId}.tok`)
  const stagingPidPath = join(runtimeDir, `.ho-${shortId}.pid`)
  const stagingMarkerPath = automaticWorkMarkerPathFor(stagingPidPath)
  const stagingLegacyRestorePath = legacyRestoreRecordsPathFor(stagingMarkerPath)
  return {
    stagingSocket,
    stagingTokenPath,
    stagingPidPath,
    cleanupStaging: () =>
      removePathsBestEffort([
        ...(process.platform !== 'win32' ? [stagingSocket] : []),
        stagingTokenPath,
        stagingPidPath,
        stagingMarkerPath,
        stagingLegacyRestorePath
      ])
  }
}

export async function rebindCanonicalEndpoint(
  stagedClient: Pick<DaemonClient, 'request'>,
  target: { socketPath: string; tokenPath: string; pidPath: string }
): Promise<void> {
  const deadline = Date.now() + REBIND_TIMEOUT_MS
  let lastError: unknown = null
  while (Date.now() < deadline) {
    try {
      await stagedClient.request('rebindEndpoint', target, 3_000)
      return
    } catch (error) {
      lastError = error
      await new Promise((r) => setTimeout(r, REBIND_RETRY_MS))
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('Timed out rebinding canonical daemon socket after live handover')
}

export async function recoverAmbiguousSameProtocolHandover(params: {
  incumbent: Pick<DaemonClient, 'request' | 'disconnect'>
  stagedClient: Pick<DaemonClient, 'request' | 'disconnect'>
  target: { socketPath: string; tokenPath: string; pidPath: string }
  cleanupStaging: () => Promise<unknown>
  onIncumbentRetiring: () => void
}): Promise<boolean> {
  // Never inspect listSessions or retire incumbent while importHandoverState is still uncommitted.
  const drainDeadline = Date.now() + IMPORT_DRAIN_WAIT_MS
  for (;;) {
    let check: CanImportHandoverResult
    try {
      check = await checkCanImportHandover(params.stagedClient)
    } catch {
      return false
    }
    if (check.ok || check.reason !== 'handover_import_in_progress') {
      break
    }
    if (Date.now() >= drainDeadline) {
      return false
    }
    await new Promise((r) => setTimeout(r, IMPORT_DRAIN_POLL_MS))
  }
  // Positively verify staged owns live adopted sessions; never rely on shutdownIfIdle (false on macOS adoption lease or null on crash).
  const listed = await params.stagedClient
    .request<{ sessions?: unknown[] }>('listSessions', undefined, 2_000)
    .catch(() => null)
  if (!listed || !Array.isArray(listed.sessions) || listed.sessions.length === 0) {
    return false
  }
  // Mark incumbent retired BEFORE retiring/rebinding so a rebind throw never shuts down the staged owner.
  params.onIncumbentRetiring()
  await params.incumbent.request('completeHandoverRetirement', undefined, 3_000).catch(() => {})
  params.incumbent.disconnect()
  await rebindCanonicalEndpoint(params.stagedClient, params.target)
  await params.cleanupStaging()
  params.stagedClient.disconnect()
  trackHandover('handover_succeeded')
  return true
}
