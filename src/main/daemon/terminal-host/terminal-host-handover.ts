import {
  type PreparedExport,
  exportPreparedRecord,
  preparedSessions,
  invalidateLifecycleOnGap,
  abortTerminalHostHandover
} from './terminal-host-handover-ownership'
export {
  abortTerminalHostHandover,
  detachTerminalHostSessionsForHandover
} from './terminal-host-handover-ownership'
import {
  registerImportedShellLifecycleStateLease,
  releaseShellLifecycleStateFile,
  type ShellLifecycleLeaseReceipt
} from '../../managed-shell-lifecycle-state-file'
import { randomBytes } from 'node:crypto'
import { HostTerminalLedger } from '../admission/host-terminal-ledger'
import { chmod, open, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  adoptSharedRustPtyHostClient,
  commitDetachedRustPtyHostOwnership,
  getActiveRustPtyHostClient,
  hasPendingRustPtyHostInit,
  shutdownSharedRustPtyHostClient
} from '../../pty/rust-pty-host/pty-backend'
import type { RustPtyHostEndpoint } from '../../pty/rust-pty-host/rust-pty-host-endpoint'
import type { HandoverSessionRecord } from '../sessions/session-handover-state'
import { resolveDaemonSessionScrollbackRows } from '../sessions/daemon-session-scrollback-window'
import type { Session } from '../sessions/session'
import {
  assignProcessToHostKillOnCloseJob,
  canReleaseHostProcessKillOnCloseJob
} from '../../windows/windows-pty-job'
import type {
  CanImportHandoverResult,
  ExportHandoverStateResult
} from '../protocol/daemon-handover-protocol'
import {
  adoptHandoverSessionRecord,
  forEachHandoverBundleLine,
  isHandoverPathInsideDir,
  isValidHandoverRecord,
  validateHandoverBundle,
  writeAllHandoverText,
  type TerminalHostHandoverBundle
} from './terminal-host-handover-bundle'

export type { TerminalHostHandoverBundle }

export type TerminalHostHandoverAccess = {
  ledgerDir?: string | undefined
  sessions: Map<string, Session>
  pendingCreations: Map<string, unknown>
  getKilledTombstoneIds: () => string[]
  addKilledTombstone: (sessionId: string) => void
  isAutomaticSession?: (sessionId: string) => boolean
  onAdoptedSessionsAdded?: (sessions: readonly { sessionId: string; automatic: boolean }[]) => void
  onAdoptedSessionExit: (sessionId: string) => void
  reportReadinessEvent?: (event: string, details: Record<string, unknown>) => void
}

export function canImportTerminalHostHandover(
  access: TerminalHostHandoverAccess
): CanImportHandoverResult {
  if (access.pendingCreations.size > 0 || hasPendingRustPtyHostInit()) {
    return { ok: false, reason: 'spawns_in_flight' }
  }
  const activeClient = getActiveRustPtyHostClient()
  if (
    activeClient &&
    !activeClient.isDetachedHost &&
    [...access.sessions.values()].some((s) => s.isAlive)
  ) {
    return { ok: false, reason: 'private_host_active' }
  }
  return { ok: true }
}

export async function exportTerminalHostHandover(
  access: TerminalHostHandoverAccess,
  bundleDir: string,
  requireFence: boolean
): Promise<ExportHandoverStateResult & { handoverId?: string }> {
  if (process.platform === 'win32' && !canReleaseHostProcessKillOnCloseJob()) {
    return { ok: false, reason: 'windows_host_job_unreleasable' }
  }
  if (access.pendingCreations.size > 0) {
    return { ok: false, reason: 'spawns_in_flight' }
  }
  const liveSessions = Array.from(access.sessions.values()).filter((s) => s.isAlive)
  if (liveSessions.length === 0) {
    return { ok: false, reason: 'no_live_sessions' }
  }
  const rustClient = getActiveRustPtyHostClient()
  if (!rustClient || !rustClient.isDetachedHost || !rustClient.endpoint) {
    return { ok: false, reason: 'detached_rust_host_inactive' }
  }
  for (const session of liveSessions) {
    if (session.isTerminating || session.shellState === 'pending') {
      return { ok: false, reason: 'session_transitioning' }
    }
    if (!session.hasRustPtyBacking) {
      return { ok: false, reason: 'non_rust_sessions_present' }
    }
  }

  const handoverId = randomBytes(16).toString('hex')
  const prepared: PreparedExport = { sessions: liveSessions }
  preparedSessions.set(access.sessions, prepared)
  const fenced = await rustClient.prepareHandover(handoverId)
  if (requireFence && !fenced) {
    await abortTerminalHostHandover(rustClient, access)
    return { ok: false, reason: 'provider_relays_active' }
  }
  let cancelled = false
  const result = await writePreparedHandover(access, bundleDir, handoverId, fenced, prepared, {
    endpoint: rustClient.endpoint,
    abortHandover: async () => {
      cancelled = preparedSessions.get(access.sessions) !== prepared
      if (!cancelled) {
        await abortTerminalHostHandover(rustClient, access)
      }
    }
  })
  if (!result.ok && cancelled) {
    return { ok: false, reason: 'handover_aborted' }
  }
  return result
}

async function writePreparedHandover(
  access: TerminalHostHandoverAccess,
  bundleDir: string,
  handoverId: string,
  fenced: boolean,
  prepared: PreparedExport,
  rustClient: { endpoint: RustPtyHostEndpoint; abortHandover(): Promise<void> }
): Promise<ExportHandoverStateResult & { handoverId?: string }> {
  const liveSessions = prepared.sessions.map((session) => ({
    sessionId: session.sessionId,
    shellLifecycle: session.shellLifecycle,
    exportHandoverRecord: () => exportPreparedRecord(access, prepared, session)
  }))
  if (access.pendingCreations.size > 0) {
    await rustClient.abortHandover()
    return { ok: false, reason: 'spawns_in_flight' }
  }
  const bundlePath = join(bundleDir, `.ho-bundle-${randomBytes(8).toString('hex')}.json`)
  const header: TerminalHostHandoverBundle = {
    // Older readers must reject bound sessions before claiming the controller.
    version: liveSessions.some((s) => s.shellLifecycle?.exportHandoverState()) ? 3 : 2,
    ...(fenced ? { handoverId, sourcePid: process.pid } : {}),
    killedTombstones: access.getKilledTombstoneIds(),
    automaticSessionIds: liveSessions
      .filter((s) => access.isAutomaticSession?.(s.sessionId) === true)
      .map((s) => s.sessionId)
  }
  const handle = await open(bundlePath, 'w', 0o600)
  let exportedCount = 0
  try {
    await writeAllHandoverText(handle, `${JSON.stringify(header)}\n`)
    for (const session of liveSessions) {
      const record = await session.exportHandoverRecord()
      if (!record) {
        await handle.close().catch(() => {})
        await removeExportedBundle(bundlePath)
        await rustClient.abortHandover()
        return { ok: false, reason: 'session_export_incomplete' }
      }
      await writeAllHandoverText(handle, `${JSON.stringify(record)}\n`)
      exportedCount += 1
    }
  } catch (error) {
    await handle.close().catch(() => {})
    await removeExportedBundle(bundlePath)
    throw error
  } finally {
    await handle.close().catch(() => {})
  }
  if (process.platform !== 'win32') {
    await chmod(bundlePath, 0o600).catch(() => {})
  }
  return {
    ok: true,
    ...(fenced ? { handoverId } : {}),
    bundlePath,
    exportedCount,
    rustHostEndpoint: rustClient.endpoint
  }
}

export function removeExportedBundle(bundlePath: string): Promise<void> {
  return rm(bundlePath, { force: true }).catch(() => {})
}

export async function importTerminalHostHandover(
  access: TerminalHostHandoverAccess,
  params: { bundlePath: string; rustHostEndpoint: RustPtyHostEndpoint; expectedBundleDir: string }
): Promise<{ importedCount: number; failedCount: number }> {
  const { bundlePath, rustHostEndpoint, expectedBundleDir } = params
  if (
    !isHandoverPathInsideDir(bundlePath, expectedBundleDir) &&
    !isHandoverPathInsideDir(bundlePath, dirname(rustHostEndpoint.tokenPath))
  ) {
    throw new Error('Invalid handover bundle path')
  }
  // Hold one open FileHandle across pre-claim validation and post-claim streaming so an unlink cannot break Pass 2.
  const bundleHandle = await open(bundlePath, 'r')
  let bundle: TerminalHostHandoverBundle
  let rustClient: Awaited<ReturnType<typeof adoptSharedRustPtyHostClient>>
  try {
    bundle = await validateHandoverBundle(bundleHandle)
    const existingClient = getActiveRustPtyHostClient()
    if (
      existingClient &&
      !existingClient.isDetachedHost &&
      access.pendingCreations.size === 0 &&
      [...access.sessions.values()].every((s) => !s.isAlive)
    ) {
      await shutdownSharedRustPtyHostClient()
    }
    rustClient = await adoptSharedRustPtyHostClient(rustHostEndpoint, {
      claimController: true,
      handoverId: bundle.version !== 1 ? bundle.handoverId : undefined,
      startBuffered: true
    })
  } catch (error) {
    await bundleHandle.close().catch(() => {})
    throw error
  }
  const liveById = new Map(rustClient.initialSessions.map((s) => [s.ptyId, s]))
  const exitedById = new Map(rustClient.initialExitedSessions.map((s) => [s.ptyId, s]))
  for (const t of Array.isArray(bundle.killedTombstones) ? bundle.killedTombstones : []) {
    if (typeof t === 'string') {
      access.addKilledTombstone(t)
    }
  }
  const autoIds = Array.isArray(bundle.automaticSessionIds) ? bundle.automaticSessionIds : []
  const automaticSessions = new Set(autoIds.filter((id): id is string => typeof id === 'string'))
  const scrollback = resolveDaemonSessionScrollbackRows()
  const adoptedForGate: { sessionId: string; automatic: boolean }[] = []
  let importedCount = 0
  const unadopted: ShellLifecycleLeaseReceipt[] = []
  let failedCount = 0
  const adoptRecord = (record: HandoverSessionRecord): void => {
    const outcome = adoptHandoverSessionRecord({
      record,
      access,
      rustClient,
      liveById,
      exitedById,
      scrollback
    })
    if (outcome === 'adopted') {
      adoptedForGate.push({
        sessionId: record.sessionId,
        automatic: automaticSessions.has(record.sessionId)
      })
      importedCount += 1
    } else {
      if (outcome === 'failed') {
        failedCount += 1
      }
      // After the controller claim the exporter can retire even on partial failure.
      // No receiver session will run exit cleanup for this private state file.
      if (!access.sessions.has(record.sessionId) && record.shellLifecycle?.lease) {
        unadopted.push(record.shellLifecycle.lease)
      }
    }
  }
  try {
    if (bundle.version === 1) {
      for (const record of bundle.sessions) {
        adoptRecord(record)
      }
    } else {
      await forEachHandoverBundleLine(bundleHandle, (line, index) => {
        if (index > 0) {
          try {
            const parsed: unknown = JSON.parse(line)
            if (isValidHandoverRecord(parsed)) {
              adoptRecord(parsed)
            } else {
              failedCount += 1
            }
          } catch (lineError) {
            failedCount += 1
            console.warn('[daemon] Failed parsing handover bundle line after claim:', lineError)
          }
        }
      })
    }
  } catch (error) {
    console.warn('[daemon] Failed reading handover bundle after claim:', error)
  } finally {
    await bundleHandle.close().catch(() => {})
  }
  try {
    access.onAdoptedSessionsAdded?.(adoptedForGate.filter((e) => access.sessions.has(e.sessionId)))
    if (bundle.version !== 1 && bundle.handoverId && 'sourcePid' in bundle) {
      HostTerminalLedger.consume(access.ledgerDir, bundle.sourcePid, bundle.handoverId)
    }
  } catch (error) {
    console.warn('[daemon] Failed to notify adopted handover sessions:', error)
  }
  for (const lease of unadopted) {
    registerImportedShellLifecycleStateLease(lease)
    await releaseShellLifecycleStateFile(lease.path)
  }
  const onGap = invalidateLifecycleOnGap([...access.sessions.values()])
  // Drain every byte and exit event buffered by orca-terminal-host during the handover window.
  try {
    await rustClient.resumeStream(5000, onGap)
  } catch (firstError) {
    await rustClient.resumeStream(5000, onGap).catch((err) => {
      console.warn('[daemon] Failed to resume terminal host stream:', err, firstError)
    })
  }
  await commitDetachedRustPtyHostOwnership().catch((error) => {
    console.warn('[daemon] Failed to commit detached terminal host ownership after claim:', error)
  })
  // Enroll after ownership commits (still before retiring daemon releases its job) so rollback never kills the host.
  if (
    process.platform === 'win32' &&
    rustClient.hostPid !== null &&
    rustClient.hostPid > 0 &&
    !assignProcessToHostKillOnCloseJob(rustClient.hostPid)
  ) {
    access.reportReadinessEvent?.('handover-windows-job-enroll-failed', {
      hostPid: rustClient.hostPid
    })
  }
  await removeExportedBundle(bundlePath)
  return { importedCount, failedCount }
}
