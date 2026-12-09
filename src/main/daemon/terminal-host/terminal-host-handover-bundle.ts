import type { FileHandle } from 'node:fs/promises'
import { StringDecoder } from 'node:string_decoder'
import type { HandoverSessionRecord } from '../sessions/session-handover-state'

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

function isHandoverHeader(value: unknown): value is TerminalHostHandoverBundle {
  if (typeof value !== 'object' || value === null || !('version' in value)) {
    return false
  }
  if (value.version === 2) {
    return true
  }
  return value.version === 1 && 'sessions' in value && Array.isArray(value.sessions)
}

function isValidHandoverRecord(value: unknown): value is HandoverSessionRecord {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const rec = value as Record<string, unknown>
  const pty =
    typeof rec.rustPty === 'object' && rec.rustPty !== null
      ? (rec.rustPty as Record<string, unknown>)
      : null
  return (
    typeof rec.sessionId === 'string' &&
    typeof rec.incarnationId === 'string' &&
    typeof rec.cols === 'number' &&
    typeof rec.rows === 'number' &&
    pty !== null &&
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
  await forEachHandoverBundleLine(handle, (line, index) => {
    const parsed: unknown = JSON.parse(line)
    if (index === 0) {
      if (!isHandoverHeader(parsed)) {
        throw new Error('Unsupported handover bundle format')
      }
      if (parsed.version === 1 && !parsed.sessions.every(isValidHandoverRecord)) {
        throw new Error('Invalid handover session record')
      }
      header = parsed
      return
    }
    if (header?.version === 2 && !isValidHandoverRecord(parsed)) {
      throw new Error('Invalid handover session record')
    }
  })
  if (!header) {
    throw new Error('Unsupported handover bundle format')
  }
  return header
}
