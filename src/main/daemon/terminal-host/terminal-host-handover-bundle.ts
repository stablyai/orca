import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import type { HandoverSessionRecord } from '../sessions/session-handover-state'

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
  bundlePath: string,
  onLine: (line: string, index: number) => void
): Promise<void> {
  const input = createReadStream(bundlePath, { encoding: 'utf8' })
  input.on('error', () => {})
  const lines = createInterface({ input, crlfDelay: Infinity })
  let index = 0
  try {
    for await (const line of lines) {
      if (line) {
        onLine(line, index)
        index += 1
      }
    }
  } finally {
    lines.close()
    input.destroy()
  }
}

/** Validates header and record metadata in O(1) memory for v2 bundles before claiming the host. */
export async function validateHandoverBundle(
  bundlePath: string
): Promise<TerminalHostHandoverBundle> {
  let header: TerminalHostHandoverBundle | null = null
  await forEachHandoverBundleLine(bundlePath, (line, index) => {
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
