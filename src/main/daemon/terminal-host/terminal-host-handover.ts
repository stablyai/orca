import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, open, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import {
  adoptSharedRustPtyHostClient,
  commitDetachedRustPtyHostOwnership,
  detachSharedRustPtyHostClient,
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

export type TerminalHostHandoverBundle =
  | {
      version: 1
      sessions: HandoverSessionRecord[]
      killedTombstones: string[]
      automaticSessionIds?: string[]
    }
  | {
      version: 2
      killedTombstones: string[]
      automaticSessionIds?: string[]
    }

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

function isHandoverHeader(value: unknown): value is TerminalHostHandoverBundle {
  if (typeof value !== 'object' || value === null || !('version' in value)) {
    return false
  }
  if (value.version === 2) {
    return true
  }
  return value.version === 1 && 'sessions' in value && Array.isArray(value.sessions)
}

async function* readHandoverBundleRecords(
  header: TerminalHostHandoverBundle,
  iter: AsyncIterator<string>
): AsyncGenerator<HandoverSessionRecord> {
  if (header.version === 1) {
    yield* header.sessions
    return
  }
  for (;;) {
    const next = await iter.next()
    if (next.done) {
      return
    }
    if (next.value) {
      const record: HandoverSessionRecord = JSON.parse(next.value)
      yield record
    }
  }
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
    !isInsideDir(bundlePath, expectedBundleDir) &&
    !isInsideDir(bundlePath, dirname(rustHostEndpoint.tokenPath))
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
    if (!isHandoverHeader(parsed)) {
      throw new Error('Unsupported handover bundle format')
    }
    const bundle = parsed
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
