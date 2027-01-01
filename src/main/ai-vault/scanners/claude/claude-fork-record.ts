import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { BoundedMap } from '#shared/collections/bounded-map'
import {
  readTranscriptSlice,
  transcriptFileStat
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { parseJsonObject } from '../../parsing/session-json-object'
import { asRecord } from '../../parsing/session-record-fields'

// Quotes inside message text are escaped, so this only matches a JSON string of its own.
const LINEAGE_TYPE = Buffer.from('"derived-from"')
const READ_BYTES = 1024 * 1024
const READ_CONCURRENCY = 4
// A page waits this long; slower reads finish behind it and mark the next answer.
const PAGE_WAIT_MS = 300

const known = new BoundedMap<string, { version: string; forked: boolean }>({ maxEntries: 2_048 })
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
  const { dev, ino, size, mtimeMs, ctimeMs } = await transcriptFileStat(path, 'scan')
  const version = [dev, ino, size, mtimeMs, ctimeMs].join(':')
  const before = known.get(path)
  if (before?.version === version) {
    return before.forked
  }
  const forked = await endsAsFork(path)
  known.set(path, { version, forked })
  return forked
}

/** The last lineage record wins, as in the transcript parser. */
async function endsAsFork(path: string): Promise<boolean> {
  let forked = false
  let start = 0
  for (;;) {
    const bytes = await readTranscriptSlice(path, start, READ_BYTES, 'scan')
    if (bytes.length === 0) {
      return forked
    }
    // The next read starts at the line this one cut off, so each line is checked whole.
    const end = bytes.lastIndexOf('\n') + 1 || bytes.length
    let at = bytes.indexOf(LINEAGE_TYPE)
    while (at !== -1 && at < end) {
      const lineStart = bytes.lastIndexOf('\n', at) + 1
      const lineBreak = bytes.indexOf('\n', at)
      const lineEnd = lineBreak === -1 ? end : lineBreak
      const record = parseJsonObject(bytes.toString('utf8', lineStart, lineEnd))
      if (record?.type === 'derived-from') {
        forked = isClaudeForkRecord(record)
      }
      at = bytes.indexOf(LINEAGE_TYPE, lineEnd)
    }
    start += end
  }
}
