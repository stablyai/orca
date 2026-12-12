import type { BigIntStats } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import { jsonlPhysicalFileId } from '../usage/source-input/jsonl/jsonl-file-checkpoint'
import { readJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
import { normalizeJsonlFileSnapshot } from '../usage/source-input/jsonl/jsonl-file-snapshot'
import type { UsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import { parseQwenTokenUsageLine } from './qwen-token-usage-parser'
import { qwenUsageAggregation } from './qwen-usage-projection'
import type { QwenUsagePersistedFile, QwenUsageProcessedFile } from './types'

export type QwenShardStat = Omit<QwenUsageProcessedFile, 'path'>

export function qwenShardStat(stats: BigIntStats): QwenShardStat {
  return {
    fileId: jsonlPhysicalFileId(stats),
    size: Number(stats.size),
    // Microseconds stay exact in a double; whole nanoseconds would not.
    mtimeMs: Number(stats.mtimeNs / 1000n) / 1000,
    ctimeNs: stats.ctimeNs.toString()
  }
}

export type QwenUsageFileParseInput = {
  path: string
  cwdBySession: ReadonlyMap<string, string | null>
  resolveWorktree: UsageWorktreeResolver
  /** Keys in shards earlier in scan order; those shards own them. */
  earlierKeys: ReadonlySet<string>
}

function sameShardStat(left: QwenShardStat, right: QwenShardStat): boolean {
  return (
    left.fileId === right.fileId &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeNs === right.ctimeNs
  )
}

/** A readable shard that kept being rewritten; the scan must fail rather than omit it. */
export class QwenShardUnstableError extends Error {}

const PREFIX_HASH_CHUNK_BYTES = 64 * 1024

async function hashPrefix(handle: FileHandle, size: number): Promise<string | null> {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(Math.min(PREFIX_HASH_CHUNK_BYTES, Math.max(size, 1)))
  for (let offset = 0; offset < size;) {
    const { bytesRead } = await handle.read(
      buffer,
      0,
      Math.min(buffer.length, size - offset),
      offset
    )
    if (bytesRead === 0) {
      return null
    }
    hash.update(buffer.subarray(0, bytesRead))
    offset += bytesRead
  }
  return hash.digest('hex')
}

/**
 * Stream one shard from byte zero through a single descriptor, up to its opening size, so the saved
 * stat describes exactly the bytes folded. Bytes appended meanwhile show up as growth next scan.
 */
export async function parseQwenUsageFile(
  input: QwenUsageFileParseInput
): Promise<QwenUsagePersistedFile> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const handle = await open(input.path, 'r')
    try {
      const opened = await handle.stat({ bigint: true })
      const stat = qwenShardStat(opened)
      const folded = createHash('sha256')
      let foldedBytes = 0
      const projection = await foldShard(input, stat, {
        handle,
        stats: normalizeJsonlFileSnapshot(opened),
        onChunk: (chunk) => {
          folded.update(chunk)
          foldedBytes += chunk.length
        }
      })
      const after = qwenShardStat(await handle.stat({ bigint: true }))
      if (sameShardStat(stat, after)) {
        return projection
      }
      // Pure growth (the active month) is fine once the folded prefix is proven unchanged.
      if (
        after.fileId === stat.fileId &&
        after.size > stat.size &&
        foldedBytes === stat.size &&
        (await hashPrefix(handle, stat.size)) === folded.digest('hex')
      ) {
        return projection
      }
    } finally {
      await handle.close()
    }
  }
  throw new QwenShardUnstableError(`Qwen usage shard kept changing while being read: ${input.path}`)
}

async function foldShard(
  input: QwenUsageFileParseInput,
  stat: QwenShardStat,
  reader: Parameters<typeof readJsonlLinesFromOffset>[2]
): Promise<QwenUsagePersistedFile> {
  const eventKeys = new Set<string>()
  const deferredEventKeys = new Set<string>()
  const sessionCwds = new Map<string, string | null>()
  const occurrences = new Map<string, number>()
  const accumulator = qwenUsageAggregation.createAccumulator()

  for await (const { line } of readJsonlLinesFromOffset(input.path, 0, reader)) {
    const parsed = parseQwenTokenUsageLine(line, input.cwdBySession)
    if (!parsed) {
      continue
    }
    let eventKey = parsed.eventKey
    if (!parsed.hasStableEventId) {
      // Identical idless rows are separate calls; number them so copies in other shards still match.
      const occurrence = occurrences.get(eventKey) ?? 0
      occurrences.set(eventKey, occurrence + 1)
      eventKey = `${eventKey}#${occurrence}`
    }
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

  return {
    path: input.path,
    ...stat,
    ...accumulator.finalize(),
    eventKeys: [...eventKeys],
    deferredEventKeys: [...deferredEventKeys],
    hasDeferredClaims: false,
    sessionCwds: [...sessionCwds]
  }
}
