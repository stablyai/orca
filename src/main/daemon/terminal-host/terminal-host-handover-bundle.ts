import type { FileHandle, open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { normalizeRuntimePathForLocalPlatform } from '../../../shared/file-access/cross-platform-path'
import { extractUncShareHost } from '../../../shared/file-access/unc-host'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { RustPtyHostClient } from '../../pty/rust-pty-host/rust-pty-host-client'
import { createDaemonPtySubprocessHandle } from '../pty-subprocess/subprocess-handle'
import {
  hydrateOutputPlaneHandoverState,
  type HandoverSessionRecord
} from '../sessions/session-handover-state'
import { Session } from '../sessions/session'
import type { TerminalHostHandoverAccess } from './terminal-host-handover'

const READ_CHUNK_BYTES = 64 * 1024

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
  // Containment under native semantics for this host only: Linux stays byte-exact (no NFC/case
  // folding), win32 folds case, darwin folds Unicode. The shared cross-platform helper folds
  // NFC everywhere, which would merge distinct Linux paths.
  const platform = process.platform
  // The local-platform normalizer maps WSL aliases to //wsl/<distro>/, which collides with a
  // plain UNC host literally named "wsl"; never compare across those kinds.
  if (isWslUncPath(resolvedCandidate) !== isWslUncPath(resolvedDir)) {
    return false
  }
  const candidateKey = normalizeRuntimePathForLocalPlatform(resolvedCandidate, platform)
  const dirKey = normalizeRuntimePathForLocalPlatform(resolvedDir, platform)
  if (candidateKey === dirKey) {
    return false
  }
  if (dirKey === '/' || /^[a-z]:\/$/i.test(dirKey)) {
    return candidateKey.startsWith(dirKey)
  }
  // Normalized keys always use '/' separators, including on win32.
  const prefix = dirKey.endsWith('/') ? dirKey : `${dirKey}/`
  return candidateKey.startsWith(prefix)
}

export function isHandoverBundleHeader(value: unknown): value is TerminalHostHandoverBundle {
  if (typeof value !== 'object' || value === null || !('version' in value)) {
    return false
  }
  return (
    value.version === 2 ||
    (value.version === 1 && 'sessions' in value && Array.isArray(value.sessions))
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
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
  onLine: (line: string, index: number) => void
): Promise<void> {
  const buf = Buffer.allocUnsafe(READ_CHUNK_BYTES)
  const decoder = new StringDecoder('utf8')
  const parts: string[] = []
  let offset = 0
  let index = 0
  const emit = (raw: string): void => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (line) {
      onLine(line, index)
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
      emit(parts.length > 0 ? `${parts.join('')}${piece}` : piece)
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
    emit(parts.join(''))
  }
}

/** Validates header and record metadata in O(1) memory for v2 bundles before claiming the host. */
export async function validateHandoverBundle(
  handle: FileHandle
): Promise<TerminalHostHandoverBundle> {
  let header: TerminalHostHandoverBundle | null = null
  let isV2 = false
  let v2RecordCount = 0
  await forEachHandoverBundleLine(handle, (line, index) => {
    const parsed: unknown = JSON.parse(line)
    if (index === 0) {
      if (!isHandoverBundleHeader(parsed)) {
        throw new Error('Unsupported handover bundle format')
      }
      if (
        parsed.version === 1 &&
        (parsed.sessions.length === 0 || !parsed.sessions.every(isValidHandoverRecord))
      ) {
        throw new Error('Invalid handover session record')
      }
      header = parsed
      isV2 = parsed.version === 2
      return
    }
    if (isV2) {
      if (!isValidHandoverRecord(parsed)) {
        throw new Error('Invalid handover session record')
      }
      v2RecordCount += 1
    }
  })
  if (!header) {
    throw new Error('Unsupported handover bundle format')
  }
  if (isV2 && v2RecordCount === 0) {
    throw new Error('Empty handover bundle')
  }
  return header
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
      subprocess: createDaemonPtySubprocessHandle({
        process: handle,
        shellPath: pty.shellPath,
        spawnCwd: pty.shellCwd,
        env: pty.shellPathEnv ? { PATH: pty.shellPathEnv } : {},
        startupCommandDeliveredInShellArgs: pty.startupCommandDeliveredInShellArgs,
        reportsChildExitStatus: pty.reportsChildExitStatus,
        sessionId: record.sessionId,
        startupAgentRecognition: null
      }),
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
    return 'adopted'
  } catch (error) {
    handle?.detachLocally()
    console.warn(`[daemon] Failed to adopt handover session ${record?.sessionId}:`, error)
    return 'failed'
  }
}
