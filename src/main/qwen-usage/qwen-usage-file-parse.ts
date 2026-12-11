import type { BigIntStats } from 'node:fs'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import { jsonlPhysicalFileId } from '../usage/source-input/jsonl/jsonl-file-checkpoint'
import { readJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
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
  /** Taken before the read, so any later write leaves a stat the next scan will not reuse. */
  stat: QwenShardStat
  cwdBySession: ReadonlyMap<string, string | null>
  resolveWorktree: UsageWorktreeResolver
  /** Keys in shards earlier in scan order; those shards own them. */
  earlierKeys: ReadonlySet<string>
}

/** Stream one monthly shard from byte zero, folding only the events this shard owns. */
export async function parseQwenUsageFile(
  input: QwenUsageFileParseInput
): Promise<QwenUsagePersistedFile> {
  const eventKeys = new Set<string>()
  const deferredEventKeys = new Set<string>()
  const sessionCwds = new Map<string, string | null>()
  const occurrences = new Map<string, number>()
  const accumulator = qwenUsageAggregation.createAccumulator()

  for await (const { line } of readJsonlLinesFromOffset(input.path, 0)) {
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
    ...input.stat,
    ...accumulator.finalize(),
    eventKeys: [...eventKeys],
    deferredEventKeys: [...deferredEventKeys],
    hasDeferredClaims: false,
    sessionCwds: [...sessionCwds]
  }
}
