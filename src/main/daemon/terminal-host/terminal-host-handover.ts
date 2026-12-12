import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, open, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import {
  adoptSharedRustPtyHostClient,
  commitDetachedRustPtyHostOwnership,
  detachSharedRustPtyHostClient,
  getActiveRustPtyHostClient,
  hasPendingRustPtyHostInit,
  shutdownSharedRustPtyHostClient
} from '../../pty/rust-pty-host/pty-backend'
import type { RustPtyHostEndpoint } from '../../pty/rust-pty-host/rust-pty-host-endpoint'
import { createDaemonPtySubprocessHandle } from '../pty-subprocess/subprocess-handle'
import { hydrateOutputPlaneHandoverState } from '../sessions/session-handover-state'
import { resolveDaemonSessionScrollbackRows } from '../sessions/daemon-session-scrollback-window'
import { extractUncShareHost } from '../../../shared/file-access/unc-host'
import { Session } from '../sessions/session'
import {
  assignProcessToHostKillOnCloseJob,
  canReleaseHostProcessKillOnCloseJob
} from '../../windows/windows-pty-job'
import type {
  CanImportHandoverResult,
  ExportHandoverStateResult
} from '../protocol/daemon-handover-protocol'
import {
  isHandoverBundleHeader,
  isHandoverPathInsideDir,
  readHandoverBundleRecords,
  writeAllHandoverText,
  type TerminalHostHandoverBundle
} from './terminal-host-handover-bundle'

export type { TerminalHostHandoverBundle }

export type TerminalHostHandoverAccess = {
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
  bundleDir: string
): Promise<ExportHandoverStateResult> {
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

  await rustClient.prepareHandover()
  try {
    if (access.pendingCreations.size > 0) {
      await rustClient.abortHandover().catch(() => {})
      return { ok: false, reason: 'spawns_in_flight' }
    }
    const bundlePath = join(bundleDir, `.ho-bundle-${randomBytes(8).toString('hex')}.json`)
    const header: TerminalHostHandoverBundle = {
      version: 2,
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
          await rm(bundlePath, { force: true }).catch(() => {})
          await rustClient.abortHandover().catch(() => {})
          return { ok: false, reason: 'session_export_incomplete' }
        }
        await writeAllHandoverText(handle, `${JSON.stringify(record)}\n`)
        exportedCount += 1
      }
    } catch (error) {
      await handle.close().catch(() => {})
      await rm(bundlePath, { force: true }).catch(() => {})
      throw error
    } finally {
      await handle.close().catch(() => {})
    }
    if (process.platform !== 'win32') {
      await chmod(bundlePath, 0o600).catch(() => {})
    }
    return {
      ok: true,
      bundlePath,
      exportedCount,
      rustHostEndpoint: rustClient.endpoint
    }
  } catch (error) {
    await rustClient.abortHandover().catch(() => {})
    throw error
  }
}

export async function abortTerminalHostHandover(): Promise<void> {
  const rustClient = getActiveRustPtyHostClient()
  if (rustClient && rustClient.isDetachedHost && !rustClient.isClosed) {
    await rustClient.abortHandover()
  }
}

export function detachTerminalHostSessionsForHandover(access: TerminalHostHandoverAccess): void {
  for (const session of access.sessions.values()) {
    session.detachForHandover()
  }
  access.sessions.clear()
}

export async function importTerminalHostHandover(
  access: TerminalHostHandoverAccess,
  params: {
    bundlePath: string
    rustHostEndpoint: RustPtyHostEndpoint
    expectedBundleDir: string
  }
): Promise<{ importedCount: number }> {
  const { bundlePath, rustHostEndpoint, expectedBundleDir } = params
  if (
    !isHandoverPathInsideDir(bundlePath, expectedBundleDir) &&
    !isHandoverPathInsideDir(bundlePath, dirname(rustHostEndpoint.tokenPath))
  ) {
    throw new Error('Invalid handover bundle path')
  }
  const input = createReadStream(bundlePath, { encoding: 'utf8' })
  input.on('error', () => {})
  const lines = createInterface({ input, crlfDelay: Infinity })
  const iter = lines[Symbol.asyncIterator]()
  const adoptedForGate: { sessionId: string; automatic: boolean }[] = []
  let rustClient: Awaited<ReturnType<typeof adoptSharedRustPtyHostClient>> | null = null
  let importedCount = 0
  try {
    let firstLine = await iter.next()
    while (!firstLine.done && !firstLine.value) {
      firstLine = await iter.next()
    }
    const parsed: unknown = firstLine.done ? null : JSON.parse(firstLine.value)
    if (!isHandoverBundleHeader(parsed)) {
      throw new Error('Unsupported handover bundle format')
    }
    const bundle = parsed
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
      startBuffered: true
    })
    const liveById = new Map(rustClient.initialSessions.map((s) => [s.ptyId, s]))
    const exitedById = new Map(rustClient.initialExitedSessions.map((s) => [s.ptyId, s]))
    for (const tombstone of bundle.killedTombstones ?? []) {
      if (typeof tombstone === 'string') {
        access.addKilledTombstone(tombstone)
      }
    }
    const automaticSessions = new Set(
      (bundle.automaticSessionIds ?? []).filter((id): id is string => typeof id === 'string')
    )
    const scrollback = resolveDaemonSessionScrollbackRows()
    for await (const record of readHandoverBundleRecords(bundle, iter)) {
      if (access.sessions.has(record.sessionId)) {
        continue
      }
      const rustLive = liveById.get(record.rustPty.ptyId)
      const rustExited = exitedById.get(record.rustPty.ptyId)
      if (!rustLive && !rustExited) {
        continue
      }
      const carry = record.rustPty.utf8CarryBase64
        ? Buffer.from(record.rustPty.utf8CarryBase64, 'base64')
        : undefined
      const handle = rustClient.adoptPty({
        ptyId: record.rustPty.ptyId,
        pid: rustLive?.pid ?? record.rustPty.pid,
        cols: record.cols,
        rows: record.rows,
        shellPath: record.rustPty.shellPath,
        ptsName: rustLive?.ptsName ?? record.rustPty.ptsName,
        hasJob: rustLive?.hasJob ?? record.rustPty.hasJob,
        usesSystemConpty: rustLive?.usesSystemConpty ?? record.rustPty.usesSystemConpty,
        initialFgPgid: rustLive?.fgPgid ?? record.rustPty.fgPgid,
        initialUtf8Carry: carry
      })
      const subprocess = createDaemonPtySubprocessHandle({
        process: handle,
        shellPath: record.rustPty.shellPath,
        spawnCwd: record.rustPty.shellCwd,
        env: record.rustPty.shellPathEnv ? { PATH: record.rustPty.shellPathEnv } : {},
        startupCommandDeliveredInShellArgs: record.rustPty.startupCommandDeliveredInShellArgs,
        reportsChildExitStatus: record.rustPty.reportsChildExitStatus,
        sessionId: record.sessionId,
        startupAgentRecognition: null
      })
      const session = new Session({
        sessionId: record.sessionId,
        incarnationId: record.incarnationId,
        handoverOutput: hydrateOutputPlaneHandoverState(record.output),
        cols: record.cols,
        rows: record.rows,
        ...(record.terminalHandle ? { terminalHandle: record.terminalHandle } : {}),
        ...(record.launchAgent ? { launchAgent: record.launchAgent } : {}),
        ...(record.wslDistro ? { wslDistro: record.wslDistro } : {}),
        uncHost: record.rustPty.shellCwd ? extractUncShareHost(record.rustPty.shellCwd) : undefined,
        ...(record.ownerBackend ? { ownerBackend: record.ownerBackend } : {}),
        subprocess,
        shellReadySupported: false,
        scrollback,
        reportReadinessEvent: access.reportReadinessEvent,
        onExit: () => access.onAdoptedSessionExit(record.sessionId)
      })
      access.sessions.set(record.sessionId, session)
      adoptedForGate.push({
        sessionId: record.sessionId,
        automatic: automaticSessions.has(record.sessionId)
      })
      importedCount += 1
    }
    access.onAdoptedSessionsAdded?.(adoptedForGate.filter((e) => access.sessions.has(e.sessionId)))
    // Drain every byte and exit event buffered by orca-terminal-host during the handover window.
    await rustClient.resumeStream()
    await commitDetachedRustPtyHostOwnership()
    // Enroll after ownership commits (still before retiring daemon releases its job) so rollback never kills the host.
    if (process.platform === 'win32' && rustClient.hostPid !== null && rustClient.hostPid > 0) {
      if (!assignProcessToHostKillOnCloseJob(rustClient.hostPid)) {
        access.reportReadinessEvent?.('handover-windows-job-enroll-failed', {
          hostPid: rustClient.hostPid
        })
      }
    }
  } catch (error) {
    for (const { sessionId } of adoptedForGate) {
      access.sessions.get(sessionId)?.detachForHandover()
      access.sessions.delete(sessionId)
    }
    if (rustClient && getActiveRustPtyHostClient() === rustClient) {
      await detachSharedRustPtyHostClient().catch(() => {})
    }
    throw error
  } finally {
    lines.close()
    input.destroy()
  }
  await rm(bundlePath, { force: true }).catch(() => {})
  return { importedCount }
}
