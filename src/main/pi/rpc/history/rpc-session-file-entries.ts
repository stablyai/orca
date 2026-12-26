import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { PiSessionEntry } from './rpc-history-import'

/** A larger log cannot be scanned twice inside the catch-up window. */
const MAX_SESSION_FILE_BYTES = 256 * 1024 * 1024

/** The persisted append log Pi loaded, minus the header and unfinished tail line. */
export type PiSessionFileIndex = {
  entries: PiSessionEntry[]
  /** Last line's id only; a navigation marker can leave Pi's real leaf earlier in the tree. */
  tailId: string | null
}

function parseRecord(line: string): Record<string, unknown> | null {
  if (line.length === 0) {
    return null
  }
  try {
    const record: unknown = JSON.parse(line)
    if (record === null || typeof record !== 'object' || Array.isArray(record)) {
      return null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: JSON.parse of an object literal yields string keys and no array.
    return record as Record<string, unknown>
  } catch {
    return null
  }
}

/** Pi's branch identity; the session header carries an id but no parent. */
function isEntry(record: Record<string, unknown>): record is PiSessionEntry {
  const { id, parentId, type } = record
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    typeof type === 'string' &&
    (parentId === null || (typeof parentId === 'string' && parentId.length > 0))
  )
}

/** A torn tail line is not an entry yet: Pi writes the newline with the record and loads only those. */
async function forEachCompleteLine(
  file: string,
  signal: AbortSignal | undefined,
  onLine: (line: string) => boolean
): Promise<void> {
  const stream = createReadStream(file, { encoding: 'utf8' })
  let pending = ''
  try {
    for await (const chunk of stream) {
      if (signal?.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error('aborted')
      }
      pending += chunk
      let start = 0
      for (
        let newline = pending.indexOf('\n');
        newline !== -1;
        newline = pending.indexOf('\n', start)
      ) {
        const raw = pending.slice(start, newline)
        start = newline + 1
        if (onLine(raw.endsWith('\r') ? raw.slice(0, -1) : raw) === false) {
          return
        }
      }
      pending = start === 0 ? pending : pending.slice(start)
    }
  } finally {
    stream.destroy()
  }
}

/** Slim entries in append order; null when the file is not a Pi v2+ log this reader can identify. */
export async function readPiSessionFileIndex(
  file: string,
  signal?: AbortSignal
): Promise<PiSessionFileIndex | null> {
  if ((await stat(file)).size > MAX_SESSION_FILE_BYTES) {
    return null
  }
  const entries: PiSessionEntry[] = []
  const seen = new Set<string>()
  let tailId: string | null = null
  let header = false
  let legacy = false
  await forEachCompleteLine(file, signal, (line) => {
    const record = parseRecord(line)
    if (!record) {
      return true
    }
    if (record.type === 'session') {
      header = true
      legacy = typeof record.version !== 'number' || record.version < 2
      return !legacy
    }
    if (!header || legacy || !isEntry(record)) {
      return true
    }
    tailId = record.id
    if (seen.has(record.id)) {
      return true
    }
    seen.add(record.id)
    entries.push({ id: record.id, parentId: record.parentId, type: record.type })
    return true
  })
  return header && !legacy ? { entries, tailId } : null
}

/** Full records for the branch Pi's answer selected, so the import decodes real message bodies. */
export async function readPiSessionFileEntries(
  file: string,
  ids: ReadonlySet<string>,
  signal?: AbortSignal
): Promise<Map<string, PiSessionEntry>> {
  const found = new Map<string, PiSessionEntry>()
  if (ids.size === 0) {
    return found
  }
  await forEachCompleteLine(file, signal, (line) => {
    if (found.size === ids.size) {
      return false
    }
    const record = parseRecord(line)
    if (record && isEntry(record) && ids.has(record.id)) {
      found.set(record.id, record)
    }
    return true
  })
  return found
}
