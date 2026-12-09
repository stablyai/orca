import { randomBytes } from 'node:crypto'
import { readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { RustPtyHostEndpoint } from '../../pty/rust-pty-host/rust-pty-host-endpoint'
import { automaticWorkMarkerPathFor } from '../admission/automatic-work-run-marker-store'
import { legacyRestoreRecordsPathFor } from '../admission/legacy-restore-records'
import { DaemonConnectionLostError, DaemonRequestTimeoutError } from '../protocol/daemon-errors'
import { DaemonClient } from '../transport/client/daemon-client'
import type { ExportHandoverStateResult } from '../protocol/daemon-handover-protocol'
import {
  PROTOCOL_VERSION,
  RUST_PTY_HANDOVER_PROTOCOL_VERSION
} from '../protocol/daemon-protocol-version'
import { resolveDaemonUnixSocketPath } from '../endpoint/publication/daemon-socket-endpoint-path'
import {
  describeHandoverDeclineReason,
  liveHandoverDeclineReason,
  logKeepingRunningDaemon
} from './daemon-live-handover-gate'
import type { DaemonProcessHandle } from './daemon-spawner'

export { liveHandoverDeclineReason }

const HANDOVER_CONNECT_TIMEOUT_MS = 3_000
const HANDOVER_RPC_TIMEOUT_MS = 10_000
const REBIND_TIMEOUT_MS = 8_000
const REBIND_RETRY_MS = 40

function stagingEndpointsFor(runtimeDir: string, socketPath: string) {
  const shortId = randomBytes(4).toString('hex')
  return {
    stagingSocket:
      process.platform === 'win32'
        ? `${socketPath}-ho-${shortId}`
        : resolveDaemonUnixSocketPath(runtimeDir, `.ho-${shortId}.sock`),
    stagingTokenPath: join(runtimeDir, `.ho-${shortId}.tok`),
    stagingPidPath: join(runtimeDir, `.ho-${shortId}.pid`)
  }
}

async function rebindCanonicalEndpoint(
  stagedClient: DaemonClient,
  { socketPath, tokenPath, pidPath }: { socketPath: string; tokenPath: string; pidPath: string }
): Promise<void> {
  const payload = { socketPath, tokenPath, pidPath }
  const deadline = Date.now() + REBIND_TIMEOUT_MS
  let lastError: unknown = null
  while (Date.now() < deadline) {
    try {
      await stagedClient.request('rebindEndpoint', payload, 3_000)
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

type HandoverImportOutcome =
  | { status: 'imported'; importedCount: number; failedCount: number }
  | { status: 'rejected' | 'ambiguous'; error: unknown }

type ImportHandoverReply = { ok: true; importedCount: number; failedCount?: number }

function isAmbiguousImportTransportError(error: unknown): boolean {
  return error instanceof DaemonRequestTimeoutError || error instanceof DaemonConnectionLostError
}

async function requestHandoverImport(
  targetClient: DaemonClient,
  payload: { bundlePath: string; rustHostEndpoint: RustPtyHostEndpoint }
): Promise<HandoverImportOutcome> {
  const send = async (): Promise<HandoverImportOutcome> => {
    const res = await targetClient.request<ImportHandoverReply>(
      'importHandoverState',
      { bundlePath: payload.bundlePath, rustHostEndpoint: payload.rustHostEndpoint },
      HANDOVER_RPC_TIMEOUT_MS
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
    if (!isAmbiguousImportTransportError(firstError)) {
      return { status: 'rejected', error: firstError }
    }
  }
  try {
    await targetClient.ensureConnectedWithin(HANDOVER_CONNECT_TIMEOUT_MS)
    return await send()
  } catch (retryError) {
    const rejected = !isAmbiguousImportTransportError(retryError) && targetClient.isConnected()
    return { status: rejected ? 'rejected' : 'ambiguous', error: retryError }
  }
}

const removePathsBestEffort = (paths: readonly string[]) =>
  Promise.all(paths.map((p) => rm(p, { force: true }).catch(() => {})))

async function pruneStaleHandoverBundles(bundleDir: string, keepPath?: string): Promise<void> {
  const entries = await readdir(bundleDir).catch(() => [])
  await removePathsBestEffort(
    entries
      .filter((name) => name.startsWith('.ho-bundle-') && name.endsWith('.json'))
      .map((name) => join(bundleDir, name))
      .filter((path) => path !== keepPath)
  )
}

async function abortExportedHandover(
  sourceClient: DaemonClient,
  bundlePath: string | null,
  keepBundle: boolean
): Promise<void> {
  if (!bundlePath) {
    return
  }
  await sourceClient.request('abortHandoverState', undefined, 3_000).catch(() => {})
  await pruneStaleHandoverBundles(dirname(bundlePath), keepBundle ? bundlePath : undefined)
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
  const cleanupStaging = () =>
    removePathsBestEffort([
      ...(process.platform !== 'win32' ? [stagingSocket] : []),
      stagingTokenPath,
      stagingPidPath,
      stagingMarkerPath,
      stagingLegacyRestorePath
    ])

  const incumbent = new DaemonClient({ ...params, protocolVersion })
  let stagedHandle: DaemonProcessHandle | null = null
  let stagedClient: DaemonClient | null = null
  let exportedBundlePath: string | null = null
  let keepExportedBundle = false
  let incumbentRetired = false
  let rebound = false

  try {
    await incumbent.ensureConnectedWithin(HANDOVER_CONNECT_TIMEOUT_MS)
    stagedHandle = await params.launchStaged(stagingSocket, stagingTokenPath, stagingPidPath)
    if (!stagedHandle) {
      logKeepingRunningDaemon('staged daemon failed to start')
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
    if (!exported?.ok) {
      logKeepingRunningDaemon(describeHandoverDeclineReason(exported?.reason))
      stagedClient.disconnect()
      incumbent.disconnect()
      await stagedHandle.shutdown().catch(() => {})
      await cleanupStaging()
      return null
    }
    exportedBundlePath = exported.bundlePath
    const importOutcome = await requestHandoverImport(stagedClient, exported)
    if (importOutcome.status !== 'imported') {
      keepExportedBundle = importOutcome.status === 'ambiguous'
      throw importOutcome.error
    }
    exportedBundlePath = null
    incumbentRetired = true
    await incumbent.request('completeHandoverRetirement', undefined, 5_000).catch(() => {})
    incumbent.disconnect()
    await rebindCanonicalEndpoint(stagedClient, params)
    rebound = true
    await cleanupStaging()
    stagedClient.disconnect()
    const failedNote = importOutcome.failedCount > 0 ? `, ${importOutcome.failedCount} failed` : ''
    console.warn(
      `[daemon] Live handover completed (${importOutcome.importedCount} session${importOutcome.importedCount === 1 ? '' : 's'} transferred cleanly to updated daemon${failedNote})`
    )
    return stagedHandle
  } catch (error) {
    await abortExportedHandover(incumbent, exportedBundlePath, keepExportedBundle)
    incumbent.disconnect()
    stagedClient?.disconnect()
    if (stagedHandle && !rebound && !incumbentRetired && !keepExportedBundle) {
      await stagedHandle.shutdown().catch(() => {})
    }
    if (!incumbentRetired && !keepExportedBundle) {
      await cleanupStaging()
    }
    logKeepingRunningDaemon(error instanceof Error ? error.message : String(error))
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
  const declineReason = liveHandoverDeclineReason('cross-protocol')
  if (declineReason) {
    logKeepingRunningDaemon(declineReason)
    return false
  }
  if (
    params.legacy.protocolVersion < RUST_PTY_HANDOVER_PROTOCOL_VERSION ||
    params.current.protocolVersion < RUST_PTY_HANDOVER_PROTOCOL_VERSION
  ) {
    return false
  }
  const legacyClient = new DaemonClient(params.legacy)
  const currentClient = new DaemonClient(params.current)
  let exportedBundlePath: string | null = null
  let keepExportedBundle = false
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
    if (!exported?.ok) {
      logKeepingRunningDaemon(describeHandoverDeclineReason(exported?.reason))
      return false
    }
    exportedBundlePath = exported.bundlePath
    const importOutcome = await requestHandoverImport(currentClient, exported)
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
    const failedNote = importOutcome.failedCount > 0 ? `, ${importOutcome.failedCount} failed` : ''
    console.warn(
      `[daemon] Cross-protocol live handover v${params.legacy.protocolVersion} -> v${params.current.protocolVersion} completed (${importOutcome.importedCount} session${importOutcome.importedCount === 1 ? '' : 's'} migrated${failedNote})`
    )
    return true
  } catch (error) {
    await abortExportedHandover(legacyClient, exportedBundlePath, keepExportedBundle)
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
