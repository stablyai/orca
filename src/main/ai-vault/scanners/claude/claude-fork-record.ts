import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { BoundedMap } from '#shared/collections/bounded-map'
import {
  readTranscriptSlice,
  transcriptFileStat
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { parseJsonObject } from '../../parsing/session-json-object'
import { asRecord } from '../../parsing/session-record-fields'

// Quotes inside message text are escaped, so only a record of its own can start this way.
const RECORD_START = Buffer.from('\n{"type":"derived-from"')
const MAX_RECORD_BYTES = 64 * 1024
const READ_BYTES = 1024 * 1024
const READ_CONCURRENCY = 4
// A page waits this long; slower reads finish behind it and mark the next answer.
const PAGE_WAIT_MS = 300

type KnownFork = { size: number; mtimeMs: number; dev: number; ino: number; forked: boolean }

const known = new BoundedMap<string, KnownFork>({ maxEntries: 2_048 })
const reading = new Map<string, Promise<boolean>>()

/** Claude Code's lineage record; /clear, launches and compaction add links that are not forks. */
export function isClaudeForkRecord(record: Record<string, unknown>): boolean {
  return (
    Array.isArray(record.sessions) &&
    record.sessions.some((source) => asRecord(source)?.via === 'fork')
  )
}

/** Marks forks among one page of search hits; the index does not store the link. */
export async function withClaudeForkMarks<
  T extends { agent: string; source: { filePath?: string } }
>(hits: readonly T[]): Promise<(T & { forkedTranscript?: true })[]> {
  const paths = new Set<string>()
  for (const { agent, source } of hits) {
    if (agent === 'claude' && source.filePath) {
      paths.add(source.filePath)
    }
  }
  const forks = new Set<string>()
  await withTimeout<unknown>(
    mapWithConcurrency([...paths], READ_CONCURRENCY, async (path) => {
      if (await isForkedTranscript(path)) {
        forks.add(path)
      }
    }),
    PAGE_WAIT_MS,
    null
  )
  return hits.map((hit) =>
    hit.source.filePath && forks.has(hit.source.filePath) ? { ...hit, forkedTranscript: true } : hit
  )
}

function isForkedTranscript(path: string): Promise<boolean> {
  const current =
    reading.get(path) ??
    readForkedTranscript(path)
      .catch(() => false)
      .finally(() => reading.delete(path))
  reading.set(path, current)
  return current
}

async function readForkedTranscript(path: string): Promise<boolean> {
  const { size, mtimeMs, dev, ino } = await transcriptFileStat(path, 'scan')
  const before = known.get(path)
  if (before?.size === size && before.mtimeMs === mtimeMs) {
    return before.forked
  }
  // Transcripts are appended to, so a longer file only needs its new end read.
  const grown = before && before.dev === dev && before.ino === ino && size > before.size
  const recordAt = await lastRecordOffset(
    path,
    grown ? Math.max(0, before.size - RECORD_START.length) : 0
  )
  let forked = grown ? before.forked : false
  if (recordAt !== null) {
    const text = (await readTranscriptSlice(path, recordAt, MAX_RECORD_BYTES, 'scan')).toString()
    const record = parseJsonObject(text.split('\n', 1)[0] ?? '')
    if (!record) {
      // Still being written: look again next time.
      return forked
    }
    forked = isClaudeForkRecord(record)
  }
  known.set(path, { size, mtimeMs, dev, ino, forked })
  return forked
}

async function lastRecordOffset(path: string, from: number): Promise<number | null> {
  // Reads overlap, so a record start split between two of them is still found.
  const overlap = RECORD_START.length - 1
  let found: number | null = null
  let start = from
  for (;;) {
    const bytes = await readTranscriptSlice(path, start, READ_BYTES, 'scan')
    const index = bytes.lastIndexOf(RECORD_START)
    if (index !== -1) {
      found = start + index + 1
    }
    if (bytes.length <= overlap) {
      return found
    }
    start += bytes.length - overlap
  }
}
