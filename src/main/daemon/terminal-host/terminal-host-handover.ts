import { randomBytes } from 'node:crypto'
import { chmod, open, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  adoptSharedRustPtyHostClient,
  getActiveRustPtyHostClient
} from '../../pty/rust-pty-host/pty-backend'
import type { RustPtyHostEndpoint } from '../../pty/rust-pty-host/rust-pty-host-endpoint'
import { createDaemonPtySubprocessHandle } from '../pty-subprocess/subprocess-handle'
import {
  hydrateOutputPlaneHandoverState,
  type HandoverSessionRecord
} from '../sessions/session-handover-state'
import { resolveDaemonSessionScrollbackRows } from '../sessions/daemon-session-scrollback-window'
import { extractUncShareHost } from '../../../shared/file-access/unc-host'
import { Session } from '../sessions/session'
import type { ExportHandoverStateResult } from '../protocol/daemon-handover-protocol'
import {
  forEachHandoverBundleLine,
  isValidHandoverRecord,
  validateHandoverBundle,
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

async function writeAll(handle: Awaited<ReturnType<typeof open>>, text: string): Promise<void> {
  const buf = Buffer.from(text, 'utf8')
  let offset = 0
  while (offset < buf.length) {
    const { bytesWritten } = await handle.write(buf, offset, buf.length - offset)
    if (bytesWritten <= 0) {
      throw new Error('Short write while writing handover bundle')
    }
    offset += bytesWritten
  }
}

function isInsideDir(candidatePath: string, expectedDir: string): boolean {
  const resolvedCandidate = resolve(candidatePath)
  const resolvedDir = resolve(expectedDir)
  return (
    resolvedCandidate.startsWith(`${resolvedDir}/`) ||
    resolvedCandidate.startsWith(`${resolvedDir}\\`)
  )
}

export async function exportTerminalHostHandover(
  access: TerminalHostHandoverAccess,
  bundleDir: string
): Promise<ExportHandoverStateResult> {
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
      await writeAll(handle, `${JSON.stringify(header)}\n`)
      for (const session of liveSessions) {
        const record = await session.exportHandoverRecord()
        if (!record) {
          await handle.close().catch(() => {})
          await rm(bundlePath, { force: true }).catch(() => {})
          await rustClient.abortHandover().catch(() => {})
          return { ok: false, reason: 'session_export_incomplete' }
        }
        await writeAll(handle, `${JSON.stringify(record)}\n`)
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
  params: { bundlePath: string; rustHostEndpoint: RustPtyHostEndpoint; expectedBundleDir: string }
): Promise<{ importedCount: number; failedCount: number }> {
  if (
    !isInsideDir(params.bundlePath, params.expectedBundleDir) &&
    !isInsideDir(params.bundlePath, dirname(params.rustHostEndpoint.tokenPath))
  ) {
    throw new Error('Invalid handover bundle path')
  }
  // Hold one open FileHandle across pre-claim validation and post-claim streaming so an unlink cannot break Pass 2.
  const bundleHandle = await open(params.bundlePath, 'r')
  let bundle: TerminalHostHandoverBundle
  let rustClient: Awaited<ReturnType<typeof adoptSharedRustPtyHostClient>>
  try {
    bundle = await validateHandoverBundle(bundleHandle)
    rustClient = await adoptSharedRustPtyHostClient(params.rustHostEndpoint, {
      claimController: true,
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
  let failedCount = 0
  const adoptRecord = (record: HandoverSessionRecord): void => {
    let handle: ReturnType<typeof rustClient.adoptPty> | null = null
    try {
      const pty = record.rustPty
      const rustLive = liveById.get(pty.ptyId)
      const rustExited = exitedById.get(pty.ptyId)
      if (access.sessions.has(record.sessionId) || (!rustLive && !rustExited)) {
        return
      }
      handle = rustClient.adoptPty({
        ptyId: pty.ptyId,
        pid: rustLive?.pid ?? pty.pid,
        cols: record.cols,
        rows: record.rows,
        shellPath: pty.shellPath,
        ptsName: rustLive?.ptsName ?? pty.ptsName,
        hasJob: rustLive?.hasJob ?? pty.hasJob,
        usesSystemConpty: rustLive?.usesSystemConpty ?? pty.usesSystemConpty,
        initialFgPgid: rustLive?.fgPgid ?? pty.fgPgid,
        initialUtf8Carry: pty.utf8CarryBase64
          ? Buffer.from(pty.utf8CarryBase64, 'base64')
          : undefined
      })
      const subprocess = createDaemonPtySubprocessHandle({
        process: handle,
        shellPath: pty.shellPath,
        spawnCwd: pty.shellCwd,
        env: pty.shellPathEnv ? { PATH: pty.shellPathEnv } : {},
        startupCommandDeliveredInShellArgs: pty.startupCommandDeliveredInShellArgs,
        reportsChildExitStatus: pty.reportsChildExitStatus,
        sessionId: record.sessionId,
        startupAgentRecognition: null
      })
      const baseOpts = {
        sessionId: record.sessionId,
        incarnationId: record.incarnationId,
        cols: record.cols,
        rows: record.rows,
        ...(record.terminalHandle ? { terminalHandle: record.terminalHandle } : {}),
        ...(record.launchAgent ? { launchAgent: record.launchAgent } : {}),
        ...(record.wslDistro ? { wslDistro: record.wslDistro } : {}),
        uncHost: pty.shellCwd ? extractUncShareHost(pty.shellCwd) : undefined,
        ...(record.ownerBackend ? { ownerBackend: record.ownerBackend } : {}),
        subprocess,
        shellReadySupported: false,
        scrollback,
        reportReadinessEvent: access.reportReadinessEvent,
        onExit: () => access.onAdoptedSessionExit(record.sessionId)
      }
      let session: Session
      try {
        session = new Session({
          ...baseOpts,
          handoverOutput: hydrateOutputPlaneHandoverState(record.output)
        })
      } catch (err) {
        console.warn(`[daemon] Handover output hydration failed for ${record.sessionId}:`, err)
        session = new Session(baseOpts)
      }
      access.sessions.set(record.sessionId, session)
      adoptedForGate.push({
        sessionId: record.sessionId,
        automatic: automaticSessions.has(record.sessionId)
      })
      importedCount += 1
    } catch (error) {
      handle?.detachLocally()
      failedCount += 1
      console.warn(`[daemon] Failed to adopt handover session ${record?.sessionId}:`, error)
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
          const parsed: unknown = JSON.parse(line)
          if (isValidHandoverRecord(parsed)) {
            adoptRecord(parsed)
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
  } catch (error) {
    console.warn('[daemon] Failed to notify adopted handover sessions:', error)
  }

  // Drain every byte and exit event buffered by orca-terminal-host during the handover window.
  try {
    await rustClient.resumeStream()
  } catch (firstError) {
    await rustClient.resumeStream().catch((err) => {
      console.warn('[daemon] Failed to resume terminal host stream:', err, firstError)
    })
  }
  await rm(params.bundlePath, { force: true }).catch(() => {})
  return { importedCount, failedCount }
}
