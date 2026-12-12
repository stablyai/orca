import type { open } from 'node:fs/promises'
import { resolve } from 'node:path'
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
    (value.version === 1 && 'sessions' in value && Array.isArray(value.sessions))
  )
}

export async function* readHandoverBundleRecords(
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
