import { restoreOpenCodeTerminalProfile } from '../../pty/opencode-terminal-profile'
import { isManagedShellLifecycleHandoverState } from '../../managed-shell-lifecycle'
import {
  validateShellLifecycleStateLease,
  registerImportedShellLifecycleStateLease,
  SHELL_LIFECYCLE_BINDING_ENV,
  SHELL_LIFECYCLE_STATE_ENV
} from '../../managed-shell-lifecycle-state-file'
import { rememberPtyCellSize } from '../../pty/resize-native-pty'
import type { FileHandle, open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { extractUncShareHost } from '../../../shared/file-access/unc-host'
import type { RustPtyHostClient } from '../../pty/rust-pty-host/rust-pty-host-client'
import { createDaemonPtySubprocessHandle } from '../pty-subprocess/subprocess-handle'
import {
  hydrateOutputPlaneHandoverState,
  type HandoverSessionRecord
} from '../sessions/session-handover-state'
import { Session } from '../sessions/session'
import type { SessionOptions } from '../sessions/session-options'
import type { TerminalHostHandoverAccess } from './terminal-host-handover'
import { isRecord } from '#shared/validation/record'

const READ_CHUNK_BYTES = 64 * 1024

export type TerminalHostHandoverBundle =
  | {
      version: 1
      sessions: HandoverSessionRecord[]
      killedTombstones: string[]
      automaticSessionIds?: string[]
    }
  | {
      version: 2 | 3
      handoverId?: string
      killedTombstones: string[]
      automaticSessionIds?: string[]
    }

export async function writeAllHandoverText(
  handle: Awaited<ReturnType<typeof open>>,
  text: string
): Promise<void> {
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

export function isHandoverPathInsideDir(candidatePath: string, expectedDir: string): boolean {
  const resolvedCandidate = resolve(candidatePath)
  const resolvedDir = resolve(expectedDir)
  return (
    resolvedCandidate.startsWith(`${resolvedDir}/`) ||
    resolvedCandidate.startsWith(`${resolvedDir}\\`)
  )
}

export function isHandoverBundleHeader(value: unknown): value is TerminalHostHandoverBundle {
  if (typeof value !== 'object' || value === null || !('version' in value)) {
    return false
  }
  return (
    value.version === 2 ||
    value.version === 3 ||
    (value.version === 1 && 'sessions' in value && Array.isArray(value.sessions))
  )
}

export function isValidHandoverRecord(value: unknown): value is HandoverSessionRecord {
  if (!isRecord(value) || !isRecord(value.rustPty)) {
    return false
  }
  const pty = value.rustPty
  return (
    typeof value.sessionId === 'string' &&
    typeof value.incarnationId === 'string' &&
    typeof value.cols === 'number' &&
    typeof value.rows === 'number' &&
    typeof pty.ptyId === 'number' &&
    typeof pty.pid === 'number' &&
    typeof pty.shellPath === 'string' &&
    typeof pty.shellCwd === 'string'
  )
}

export async function forEachHandoverBundleLine(
  handle: FileHandle,
  onLine: (line: string, index: number) => void | Promise<void>
): Promise<void> {
  const buf = Buffer.allocUnsafe(READ_CHUNK_BYTES)
  const decoder = new StringDecoder('utf8')
  const parts: string[] = []
  let offset = 0
  let index = 0
  const emit = async (raw: string): Promise<void> => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (line) {
      await onLine(line, index)
      index += 1
    }
  }
  for (;;) {
    const { bytesRead } = await handle.read(buf, 0, buf.length, offset)
    if (bytesRead <= 0) {
      break
    }
    offset += bytesRead
    const chunk = decoder.write(buf.subarray(0, bytesRead))
    let start = 0
    let nl = chunk.indexOf('\n', start)
    while (nl !== -1) {
      const piece = chunk.slice(start, nl)
      await emit(parts.length > 0 ? `${parts.join('')}${piece}` : piece)
      parts.length = 0
      start = nl + 1
      nl = chunk.indexOf('\n', start)
    }
    if (start < chunk.length) {
      parts.push(start === 0 ? chunk : chunk.slice(start))
    }
  }
  const tail = decoder.end()
  if (tail) {
    parts.push(tail)
  }
  if (parts.length > 0) {
    await emit(parts.join(''))
  }
}

/** Validates header and record metadata in O(1) memory for v2 bundles before claiming the host. */
export async function validateHandoverBundle(
  handle: FileHandle
): Promise<TerminalHostHandoverBundle> {
  let header: TerminalHostHandoverBundle | null = null
  let streamed = false
  let recordCount = 0
  await forEachHandoverBundleLine(handle, async (line, index) => {
    const parsed: unknown = JSON.parse(line)
    if (index === 0) {
      if (!isHandoverBundleHeader(parsed)) {
        throw new Error('Unsupported handover bundle format')
      }
      if (
        parsed.version === 1 &&
        (parsed.sessions.length === 0 ||
          !parsed.sessions.every((r) => isValidHandoverRecord(r) && r.shellLifecycle === undefined))
      ) {
        throw new Error('Invalid handover session record')
      }
      header = parsed
      streamed = parsed.version !== 1
      return
    }
    if (streamed) {
      if (!isValidHandoverRecord(parsed)) {
        throw new Error('Invalid handover session record')
      }
      const lifecycle = parsed.shellLifecycle
      if (lifecycle !== undefined) {
        if (
          header?.version !== 3 ||
          !lifecycle ||
          !isManagedShellLifecycleHandoverState(lifecycle.filter)
        ) {
          throw new Error('Invalid shell lifecycle handover')
        }
        if (lifecycle.lease !== undefined) {
          await validateShellLifecycleStateLease(lifecycle.lease)
        }
      }
      recordCount += 1
    }
  })
  if (!header) {
    throw new Error('Unsupported handover bundle format')
  }
  if (streamed && recordCount === 0) {
    throw new Error('Empty handover bundle')
  }
  return header
}

// The session outlives its handover payload.
function adoptedSessionExitHandler(
  access: TerminalHostHandoverAccess,
  sessionId: string
): () => void {
  return () => access.onAdoptedSessionExit(sessionId)
}

export function adoptHandoverSessionRecord(params: {
  record: HandoverSessionRecord
  access: TerminalHostHandoverAccess
  rustClient: RustPtyHostClient
  liveById: ReadonlyMap<number, RustPtyHostClient['initialSessions'][number]>
  exitedById: ReadonlyMap<number, RustPtyHostClient['initialExitedSessions'][number]>
  scrollback: number
}): 'adopted' | 'skipped' | 'failed' {
  const { record, access, rustClient, liveById, exitedById, scrollback } = params
  let handle: ReturnType<typeof rustClient.adoptPty> | null = null
  try {
    const pty = record.rustPty
    const rustLive = liveById.get(pty.ptyId)
    if (access.sessions.has(record.sessionId) || (!rustLive && !exitedById.has(pty.ptyId))) {
      return 'skipped'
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
      initialUtf8Carry: pty.utf8CarryBase64 ? Buffer.from(pty.utf8CarryBase64, 'base64') : undefined
    })
    const env: Record<string, string> = pty.shellPathEnv ? { PATH: pty.shellPathEnv } : {}
    const lifecycle = record.shellLifecycle
    if (lifecycle) {
      env[SHELL_LIFECYCLE_BINDING_ENV] = lifecycle.filter.binding
    }
    if (lifecycle?.lease) {
      registerImportedShellLifecycleStateLease(lifecycle.lease)
      env[SHELL_LIFECYCLE_STATE_ENV] = lifecycle.lease.path
    }
    if (pty.cell) {
      rememberPtyCellSize(handle, pty.cell)
    }
    const baseOpts: SessionOptions = {
      sessionId: record.sessionId,
      shellMarkHistoryUnknown: true,
      incarnationId: record.incarnationId,
      cols: record.cols,
      rows: record.rows,
      ...(record.terminalHandle ? { terminalHandle: record.terminalHandle } : {}),
      ...(record.launchAgent ? { launchAgent: record.launchAgent } : {}),
      ...(record.wslDistro ? { wslDistro: record.wslDistro } : {}),
      uncHost: pty.shellCwd ? extractUncShareHost(pty.shellCwd) : undefined,
      ...(record.ownerBackend ? { ownerBackend: record.ownerBackend } : {}),
      handoverShellLifecycle: lifecycle?.filter,
      subprocess: createDaemonPtySubprocessHandle({
        process: handle,
        shellPath: pty.shellPath,
        spawnCwd: pty.shellCwd,
        env,
        startupCommandDeliveredInShellArgs: pty.startupCommandDeliveredInShellArgs,
        reportsChildExitStatus: pty.reportsChildExitStatus,
        sessionId: record.sessionId,
        isAgent: Boolean(record.launchAgent),
        startupAgentRecognition: null
      }),
      shellReadySupported: false,
      scrollback,
      reportReadinessEvent: access.reportReadinessEvent,
      onExit: adoptedSessionExitHandler(access, record.sessionId)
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
    restoreOpenCodeTerminalProfile(session, record.openCodeProfileId)
    session.launchNote.current = record.launchNote ?? null
    access.sessions.set(record.sessionId, session)
    return 'adopted'
  } catch (error) {
    handle?.detachLocally()
    console.warn(`[daemon] Failed to adopt handover session ${record?.sessionId}:`, error)
    return 'failed'
  }
}
