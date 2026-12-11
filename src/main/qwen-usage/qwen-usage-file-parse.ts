import type { BigIntStats } from 'node:fs'
import { open } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import { jsonlPhysicalFileId } from '../usage/source-input/jsonl/jsonl-file-checkpoint'
import type { UsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import { parseQwenTokenUsageLine } from './qwen-token-usage-parser'
import {
  eventKeyWithOccurrence,
  mergeFileProjections,
  qwenUsageAggregation
} from './qwen-usage-projection'
import type { QwenUsagePersistedFile, QwenUsageProcessedFile } from './types'

const LINE_FEED = 0x0a
const OCCURRENCE_SUFFIX = /#(\d+)$/

export type QwenShardStat = Omit<QwenUsageProcessedFile, 'path'>

export function qwenShardStat(stats: BigIntStats): QwenShardStat {
  return {
    fileId: jsonlPhysicalFileId(stats),
    size: Number(stats.size),
    // Microseconds stay exact in a double; whole nanoseconds would not.
    mtimeMs: Number(stats.mtimeNs / 1000n) / 1000
  }
}

export type QwenUsageFileParseInput = {
  path: string
  cwdBySession: ReadonlyMap<string, string | null>
  resolveWorktree: UsageWorktreeResolver
  /** Keys in shards earlier in scan order; those shards own them. */
  earlierKeys: ReadonlySet<string>
  /** Prior projection whose attribution and ownership the caller verified as current. */
  resumable?: QwenUsagePersistedFile
}

type ShardSnapshot = { stat: QwenShardStat; bytes: Buffer }

/** One pinned read: the projection and its checkpoint come from these exact bytes. */
async function readShardSnapshot(path: string): Promise<ShardSnapshot | null> {
  const handle = await open(path, 'r')
  try {
    const stat = qwenShardStat(await handle.stat({ bigint: true }))
    const bytes = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (bytesRead === 0) {
        return null
      }
      offset += bytesRead
    }
    return { stat, bytes }
  } finally {
    await handle.close()
  }
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Resume only when the same file grew and every previously folded byte is unchanged. */
function provenAppendBase(
  { stat, bytes }: ShardSnapshot,
  previous: QwenUsagePersistedFile | undefined
): QwenUsagePersistedFile | null {
  const checkpoint = previous?.parseCheckpoint
  if (
    !previous ||
    !checkpoint ||
    previous.fileId === null ||
    previous.fileId !== stat.fileId ||
    stat.size <= previous.size ||
    checkpoint.parsedBytes > previous.size
  ) {
    return null
  }
  return sha256(bytes.subarray(0, checkpoint.parsedBytes)) === checkpoint.prefixSha256
    ? previous
    : null
}

function occurrenceCounts(eventKeys: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const eventKey of eventKeys) {
    const match = OCCURRENCE_SUFFIX.exec(eventKey)
    if (match) {
      const contentKey = eventKey.slice(0, match.index)
      counts.set(contentKey, Math.max(counts.get(contentKey) ?? 0, Number(match[1]) + 1))
    }
  }
  return counts
}

function* jsonlLines(
  bytes: Buffer,
  start: number
): Generator<{ line: string; endOffset: number; terminated: boolean }> {
  let lineStart = start
  while (lineStart < bytes.length) {
    const lineFeed = bytes.indexOf(LINE_FEED, lineStart)
    const lineEnd = lineFeed === -1 ? bytes.length : lineFeed
    yield {
      line: bytes.toString('utf8', lineStart, lineEnd),
      endOffset: lineFeed === -1 ? lineEnd : lineFeed + 1,
      terminated: lineFeed !== -1
    }
    lineStart = lineEnd + 1
  }
}

function foldShard(
  snapshot: ShardSnapshot,
  input: QwenUsageFileParseInput
): QwenUsagePersistedFile {
  const base = provenAppendBase(snapshot, input.resumable)
  const start = base?.parseCheckpoint?.parsedBytes ?? 0
  const eventKeys = new Set(base?.eventKeys)
  const deferredEventKeys = new Set(base?.deferredEventKeys)
  const sessionCwds = new Map(base?.sessionCwds)
  const occurrences = occurrenceCounts(base?.eventKeys ?? [])
  const accumulator = qwenUsageAggregation.createAccumulator()
  let parsedBytes = start
  let countedUnterminatedTail = false

  for (const { line, endOffset, terminated } of jsonlLines(snapshot.bytes, start)) {
    if (terminated) {
      parsedBytes = endOffset
    }
    const parsed = parseQwenTokenUsageLine(line, input.cwdBySession)
    if (!parsed) {
      continue
    }
    // A valid tail without newline may still grow: count it, but never resume past it.
    countedUnterminatedTail ||= !terminated
    const occurrence = occurrences.get(parsed.eventKey) ?? 0
    occurrences.set(parsed.eventKey, occurrence + 1)
    const eventKey = eventKeyWithOccurrence(parsed.eventKey, occurrence, parsed.hasStableEventId)
    if (eventKeys.has(eventKey)) {
      continue
    }
    eventKeys.add(eventKey)
    if (input.earlierKeys.has(eventKey)) {
      deferredEventKeys.add(eventKey)
      continue
    }
    sessionCwds.set(parsed.sessionId, parsed.cwd)
    const attributed = attributeUsageEvent(parsed, input.resolveWorktree)
    if (attributed) {
      accumulator.add(parsed.localDay ? { ...attributed, day: parsed.localDay } : attributed)
    }
  }

  const appended = accumulator.finalize()
  return {
    path: input.path,
    ...snapshot.stat,
    ...(base ? mergeFileProjections(base, appended) : appended),
    eventKeys: [...eventKeys],
    deferredEventKeys: [...deferredEventKeys],
    hasDeferredClaims: false,
    sessionCwds: [...sessionCwds],
    parseCheckpoint: countedUnterminatedTail
      ? null
      : { parsedBytes, prefixSha256: sha256(snapshot.bytes.subarray(0, parsedBytes)) }
  }
}

/** Parse one monthly shard, resuming from its checkpoint only on a proven append. */
export async function parseQwenUsageFile(
  input: QwenUsageFileParseInput
): Promise<QwenUsagePersistedFile> {
  // A short read means the file shrank mid-read; retry once, then report it unreadable.
  for (let attempt = 0; attempt < 2; attempt++) {
    const snapshot = await readShardSnapshot(input.path)
    if (snapshot) {
      return foldShard(snapshot, input)
    }
  }
  throw new Error(`Qwen usage shard shrank while reading: ${input.path}`)
}
