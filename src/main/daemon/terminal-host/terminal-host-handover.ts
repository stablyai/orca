import { isManagedShellLifecycleHandoverState } from '../../managed-shell-lifecycle'
import {
  validateShellLifecycleStateLease,
  registerImportedShellLifecycleStateLease,
  releaseShellLifecycleStateFile,
  SHELL_LIFECYCLE_BINDING_ENV,
  SHELL_LIFECYCLE_STATE_ENV,
  type ShellLifecycleLeaseReceipt
} from '../../managed-shell-lifecycle-state-file'
import { randomBytes } from 'node:crypto'
import { chmod, readFile, rm, writeFile } from 'node:fs/promises'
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

export type TerminalHostHandoverBundle = {
  version: 1 | 2
  sessions: HandoverSessionRecord[]
  killedTombstones: string[]
}

export type TerminalHostHandoverAccess = {
  sessions: Map<string, Session>
  pendingCreations: Map<string, unknown>
  getKilledTombstoneIds: () => string[]
  addKilledTombstone: (sessionId: string) => void
  onAdoptedSessionExit: (sessionId: string) => void
  reportReadinessEvent?: (event: string, details: Record<string, unknown>) => void
}

function invalidateLifecycleOnGap(sessions: readonly Session[]) {
  return (ptyId: number) => {
    for (const session of sessions) {
      session.invalidateShellLifecycleOutputGap(ptyId)
    }
  }
}

const preparedSessions = new WeakMap<Map<string, Session>, Session[]>()

async function abortPreparedSessions(access: TerminalHostHandoverAccess): Promise<void> {
  const sessions = preparedSessions.get(access.sessions) ?? []
  preparedSessions.delete(access.sessions)
  await Promise.all(sessions.map((session) => session.abortShellLifecycleHandover()))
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

  const onOutputGap = invalidateLifecycleOnGap(liveSessions)
  await rustClient.prepareHandover()
  preparedSessions.set(access.sessions, liveSessions)
  try {
    if (access.pendingCreations.size > 0) {
      await abortPreparedSessions(access)
      await rustClient.abortHandover(5_000, onOutputGap).catch(() => {})
      return { ok: false, reason: 'spawns_in_flight' }
    }
    const records: HandoverSessionRecord[] = []
    for (const session of liveSessions) {
      const record = await session.exportHandoverRecord()
      if (!record) {
        await abortPreparedSessions(access)
        await rustClient.abortHandover(5_000, onOutputGap).catch(() => {})
        return { ok: false, reason: 'session_export_incomplete' }
      }
      records.push(record)
    }
    const bundle: TerminalHostHandoverBundle = {
      version: records.some((record) => record.shellLifecycle) ? 2 : 1,
      sessions: records,
      killedTombstones: access.getKilledTombstoneIds()
    }
    const bundlePath = join(bundleDir, `.ho-bundle-${randomBytes(8).toString('hex')}.json`)
    await writeFile(bundlePath, JSON.stringify(bundle), { mode: 0o600 })
    if (process.platform !== 'win32') {
      await chmod(bundlePath, 0o600).catch(() => {})
    }
    return {
      ok: true,
      bundlePath,
      exportedCount: records.length,
      rustHostEndpoint: rustClient.endpoint
    }
  } catch (error) {
    await abortPreparedSessions(access)
    await rustClient.abortHandover(5_000, onOutputGap).catch(() => {})
    throw error
  }
}

export async function abortTerminalHostHandover(access: TerminalHostHandoverAccess): Promise<void> {
  const sessions = preparedSessions.get(access.sessions) ?? [...access.sessions.values()]
  await abortPreparedSessions(access)
  const rustClient = getActiveRustPtyHostClient()
  if (rustClient && rustClient.isDetachedHost && !rustClient.isClosed) {
    await rustClient.abortHandover(5_000, invalidateLifecycleOnGap(sessions))
  }
}

export function detachTerminalHostSessionsForHandover(access: TerminalHostHandoverAccess): void {
  for (const session of preparedSessions.get(access.sessions) ?? []) {
    session.commitShellLifecycleHandover()
  }
  preparedSessions.delete(access.sessions)
  for (const session of access.sessions.values()) {
    session.detachForHandover()
  }
  access.sessions.clear()
}

function isHandoverBundle(value: unknown): value is TerminalHostHandoverBundle {
  return (
    typeof value === 'object' &&
    value !== null &&
    'version' in value &&
    (value.version === 1 || value.version === 2) &&
    'sessions' in value &&
    Array.isArray(value.sessions)
  )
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
  const raw = await readFile(bundlePath, 'utf8')
  const parsed: unknown = JSON.parse(raw)
  if (!isHandoverBundle(parsed)) {
    throw new Error('Unsupported handover bundle format')
  }
  const bundle = parsed
  const leases = new Map<HandoverSessionRecord, ShellLifecycleLeaseReceipt>()
  for (const record of bundle.sessions) {
    const lifecycle = record.shellLifecycle
    if (lifecycle === undefined) {
      continue
    }
    if (
      bundle.version !== 2 ||
      !lifecycle ||
      !isManagedShellLifecycleHandoverState(lifecycle.filter)
    ) {
      throw new Error('Invalid shell lifecycle handover')
    }
    if (lifecycle.lease !== undefined) {
      leases.set(record, await validateShellLifecycleStateLease(lifecycle.lease))
    }
  }

  const rustClient = await adoptSharedRustPtyHostClient(rustHostEndpoint, {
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

  const scrollback = resolveDaemonSessionScrollbackRows()
  let importedCount = 0
  for (const record of bundle.sessions) {
    if (access.sessions.has(record.sessionId)) {
      continue
    }
    const lease = leases.get(record)
    if (lease) {
      registerImportedShellLifecycleStateLease(lease)
    }
    const rustLive = liveById.get(record.rustPty.ptyId)
    const rustExited = exitedById.get(record.rustPty.ptyId)
    if (!rustLive && !rustExited) {
      // Session exited and was already reaped before controller takeover; skip cleanly.
      if (lease) {
        await releaseShellLifecycleStateFile(lease.path)
      }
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
    const env: Record<string, string> = record.rustPty.shellPathEnv
      ? { PATH: record.rustPty.shellPathEnv }
      : {}
    if (record.shellLifecycle) {
      env[SHELL_LIFECYCLE_BINDING_ENV] = record.shellLifecycle.filter.binding
    }
    if (lease) {
      env[SHELL_LIFECYCLE_STATE_ENV] = lease.path
    }
    const subprocess = createDaemonPtySubprocessHandle({
      process: handle,
      shellPath: record.rustPty.shellPath,
      spawnCwd: record.rustPty.shellCwd,
      env,
      startupCommandDeliveredInShellArgs: record.rustPty.startupCommandDeliveredInShellArgs,
      reportsChildExitStatus: record.rustPty.reportsChildExitStatus,
      sessionId: record.sessionId,
      startupAgentRecognition: null
    })
    const session = new Session({
      sessionId: record.sessionId,
      incarnationId: record.incarnationId,
      handoverOutput: hydrateOutputPlaneHandoverState(record.output),
      handoverShellLifecycle: record.shellLifecycle?.filter,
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
    importedCount += 1
  }

  // Drain every byte and exit event buffered by orca-terminal-host during the handover window.
  await rustClient.resumeStream(5_000, invalidateLifecycleOnGap([...access.sessions.values()]))
  await rm(bundlePath, { force: true }).catch(() => {})
  return { importedCount }
}
