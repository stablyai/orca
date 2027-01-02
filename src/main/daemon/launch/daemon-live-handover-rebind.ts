import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { RustNativeDaemonLaunchDetail } from '#shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'
import { errorMessage } from '#shared/errors/error-message'
import { noteRetiringProviderRelayDaemon } from '../../provider-relay/provider-relay-exit-probes'
import type { RustPtyHostEndpoint } from '../../pty/rust-pty-host/rust-pty-host-endpoint'
import { trackRustNativeDaemonLaunch } from '../../telemetry/rust-native-daemon-telemetry'
import { isUnknownRequestTypeError } from '../endpoint/identity/daemon-endpoint-errors'
import { DaemonConnectionLostError, DaemonRequestTimeoutError } from '../protocol/daemon-errors'
import type {
  CanImportHandoverResult,
  CompleteHandoverRetirementResult,
  ImportHandoverStateResult
} from '../protocol/daemon-handover-protocol'
import { DaemonClient } from '../transport/client/daemon-client'
import { automaticWorkMarkerPathFor } from '../admission/automatic-work-run-marker-store'
import { legacyRestoreRecordsPathFor } from '../admission/legacy-restore-records'
import { classifyHandoverFailureDetail } from './daemon-live-handover-gate'
import type { NotMovedAsideReason } from './daemon-spawner-types'
import { ensureDaemonSocketDirAsync } from '../endpoint/publication/daemon-socket-endpoint-path'
import { resolveDaemonUnixSocketPath } from '../endpoint/publication/daemon-unix-socket-path'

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

const EXPORT_DECLINE_DETAILS: Readonly<Record<string, RustNativeDaemonLaunchDetail | null>> = {
  no_live_sessions: null,
  session_export_incomplete: 'export_incomplete',
  provider_relays_active: 'chats_active',
  spawns_in_flight: 'spawns_in_flight',
  other_clients_connected: 'other_clients_connected',
  session_transitioning: 'session_transitioning'
}

/** A refused export keeps the user on the old daemon, so each reason must be countable. */
export function trackExportDeclined(
  reason: string | undefined,
  notMoved?: NotMovedAsideReason
): void {
  if (notMoved === 'no_free_address' && reason === 'provider_relays_active') {
    trackHandover('fallback_node', 'chats_active_no_address')
    return
  }
  const known = reason === undefined ? undefined : EXPORT_DECLINE_DETAILS[reason]
  if (known !== null) {
    trackHandover('fallback_node', known ?? 'export_declined')
  }
}

/** Without a free launchd slot the staged launch cannot start, whatever error it ends with. */
export function sameProtocolFailureDetail(
  error: unknown,
  stage: Parameters<typeof classifyHandoverFailureDetail>[1],
  notMoved?: NotMovedAsideReason
): RustNativeDaemonLaunchDetail {
  return notMoved === 'no_launch_slot' && stage === 'staged_launch'
    ? 'no_launch_slot'
    : classifyHandoverFailureDetail(error, stage)
}

export function reportHandoverSucceeded(
  outcome: { importedCount: number; failedCount: number },
  crossProtocol?: { fromVersion: number; toVersion: number }
): void {
  trackHandover('handover_succeeded')
  const plural = outcome.importedCount === 1 ? '' : 's'
  const failed = outcome.failedCount > 0 ? `, ${outcome.failedCount} failed` : ''
  console.warn(
    crossProtocol
      ? `[daemon] Cross-protocol live handover v${crossProtocol.fromVersion} -> v${crossProtocol.toVersion} completed (${outcome.importedCount} session${plural} migrated${failed})`
      : `[daemon] Live handover completed (${outcome.importedCount} session${plural} transferred cleanly to updated daemon${failed})`
  )
}

export {
  canHandOverWindowsSource,
  sameProtocolIncumbentDeclineReason
} from './daemon-live-handover-gate'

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

function removePathsBestEffort(paths: readonly string[]): Promise<void[]> {
  return Promise.all(paths.map((p) => rm(p, { force: true }).catch(() => {})))
}

export async function retireLegacyHandoverSource(
  legacyClient: DaemonClient,
  legacy: { protocolVersion: number; pidPath: string; tokenPath: string; socketPath: string },
  launchNonce: string | undefined
): Promise<'retired' | 'retained' | 'unknown'> {
  const complete = (client: DaemonClient) =>
    client.request<CompleteHandoverRetirementResult>('completeHandoverRetirement', undefined, 5_000)
  let source = legacyClient.getDaemonIdentity()
  let reply
  try {
    reply = await complete(legacyClient)
  } catch (error) {
    if (!launchNonce || (legacyClient.isConnected() && !isAmbiguousTransportError(error))) {
      return 'unknown'
    }
    legacyClient.disconnect()
    const retry = new DaemonClient(legacy)
    try {
      await retry.ensureConnectedWithin(3_000)
      source = retry.getDaemonIdentity()
      if (source?.launchNonce !== launchNonce) {
        return 'unknown'
      }
      if (source.retainedForChats) {
        return 'retained'
      }
      reply = await complete(retry)
    } catch {
      return 'unknown'
    } finally {
      retry.disconnect()
    }
  }
  if (reply?.retiring !== true) {
    return reply?.retainedForChats ? 'retained' : 'unknown'
  }
  if (source?.launchNonce && source.launchNonce === launchNonce && source.pid !== process.pid) {
    noteRetiringProviderRelayDaemon(source)
  }
  return 'retired'
}

type HandoverImportOutcome =
  | { status: 'imported'; importedCount: number; failedCount: number }
  | { status: 'rejected' | 'ambiguous'; error: unknown }

function isAmbiguousTransportError(error: unknown): boolean {
  return error instanceof DaemonRequestTimeoutError || error instanceof DaemonConnectionLostError
}

export async function requestHandoverImport(
  targetClient: Pick<DaemonClient, 'request' | 'ensureConnectedWithin' | 'isConnected'>,
  payload: { bundlePath: string; rustHostEndpoint: RustPtyHostEndpoint },
  timeouts: { connectTimeoutMs: number; rpcTimeoutMs: number }
): Promise<HandoverImportOutcome> {
  const send = async (): Promise<HandoverImportOutcome> => {
    const res = await targetClient.request<ImportHandoverStateResult>(
      'importHandoverState',
      { bundlePath: payload.bundlePath, rustHostEndpoint: payload.rustHostEndpoint },
      timeouts.rpcTimeoutMs
    )
    return {
      status: 'imported',
      importedCount: res.importedCount,
      failedCount: res.failedCount ?? 0
    }
  }
  try {
    return await send()
  } catch (firstError) {
    if (!isAmbiguousTransportError(firstError)) {
      return { status: 'rejected', error: firstError }
    }
  }
  try {
    await targetClient.ensureConnectedWithin(timeouts.connectTimeoutMs)
    return await send()
  } catch (retryError) {
    const rejected = !isAmbiguousTransportError(retryError) && targetClient.isConnected()
    return { status: rejected ? 'rejected' : 'ambiguous', error: retryError }
  }
}

async function removeHandoverBundle(path: string): Promise<void> {
  if (/^\.ho-bundle-.+\.json$/.test(basename(path))) {
    await rm(path, { force: true }).catch(() => {})
  }
}

export async function abortExportedHandover(
  sourceClient: Pick<DaemonClient, 'request'>,
  bundlePath: string | null,
  keepBundle: boolean,
  exportRequested = false
): Promise<boolean> {
  if (!bundlePath && !exportRequested) {
    return true
  }
  const aborted = await sourceClient.request('abortHandoverState', undefined, 3_000).then(
    () => true,
    () => false
  )
  if (!keepBundle && bundlePath) {
    await removeHandoverBundle(bundlePath)
  }
  return aborted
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
    ensureStagingSocketDir: async () => {
      if (process.platform === 'win32') {
        return
      }
      try {
        await ensureDaemonSocketDirAsync(stagingSocket)
      } catch (error) {
        const detail = errorMessage(error)
        throw new Error(`Staging daemon socket directory preparation failed: ${detail}`, {
          cause: error
        })
      }
    },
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

async function recoverAmbiguousSameProtocolHandover(params: {
  incumbent: Pick<DaemonClient, 'request' | 'disconnect'>
  stagedClient: Pick<DaemonClient, 'request' | 'disconnect'> & {
    ensureConnectedWithin?: DaemonClient['ensureConnectedWithin']
  }
  target: { socketPath: string; tokenPath: string; pidPath: string }
  cleanupStaging: () => Promise<unknown>
  onIncumbentRetiring: () => void
  onIncumbentRetirementAccepted?: () => void
}): Promise<boolean> {
  // Reconnect if importHandoverState failed with DaemonConnectionLostError before probing staged.
  if (params.stagedClient.ensureConnectedWithin) {
    try {
      await params.stagedClient.ensureConnectedWithin(2_000)
    } catch {
      return false
    }
  }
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
  const retireReply = await params.incumbent
    .request<CompleteHandoverRetirementResult>('completeHandoverRetirement', undefined, 3_000)
    .catch(() => null)
  if (retireReply?.retiring === true) {
    params.onIncumbentRetirementAccepted?.()
  }
  params.incumbent.disconnect()
  await rebindCanonicalEndpoint(params.stagedClient, params.target)
  await params.cleanupStaging()
  params.stagedClient.disconnect()
  trackHandover('handover_succeeded')
  return true
}

export async function tryRecoverAmbiguousSameProtocolHandover(
  params: Parameters<typeof recoverAmbiguousSameProtocolHandover>[0] & {
    exportedBundlePath: string | null
  }
): Promise<boolean> {
  try {
    if (await recoverAmbiguousSameProtocolHandover(params)) {
      if (params.exportedBundlePath) {
        await removeHandoverBundle(params.exportedBundlePath)
      }
      return true
    }
  } catch (recoveryError) {
    console.error('[daemon] Same-protocol handover recovery rebind failed:', recoveryError)
  }
  return false
}
