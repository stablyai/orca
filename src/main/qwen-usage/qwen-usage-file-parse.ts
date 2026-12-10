import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import { readJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
import type { UsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import { parseQwenTokenUsageLine } from './qwen-token-usage-parser'
import {
  buildQwenUsageParseCheckpoint,
  openQwenUsageJsonlReader,
  resolveQwenUsageParseCheckpoint,
  validateQwenUsageJsonlReader
} from './qwen-usage-parse-resume'
import {
  eventKeyWithOccurrence,
  mergeFileProjections,
  qwenUsageAggregation
} from './qwen-usage-projection'
import type { QwenUsagePersistedFile, QwenUsageProcessedFile } from './types'

export type QwenUsageFileParseInput = {
  info: QwenUsageProcessedFile
  cwdBySession: ReadonlyMap<string, string | null>
  resolveWorktree: UsageWorktreeResolver
  claimEventKey: (eventKey: string) => boolean
  /** Drop this file's claims from the shared map before a mid-read retry. */
  releaseClaimedEventKeys: () => void
  /** Prefix checkpoint keys another shard already reclaimed must not resume into the merge. */
  retainPriorPrefixKey?: (eventKey: string) => boolean
  previous?: QwenUsagePersistedFile
}

/** Parse one monthly shard, optionally resuming from a prior checkpoint. */
export async function parseQwenUsageFile(
  input: QwenUsageFileParseInput
): Promise<QwenUsagePersistedFile> {
  // Mirror Codex: at most one mid-read invalidation retry, then fail instead of spinning.
  let allowResume = true
  for (let attempt = 0; attempt < 2; attempt++) {
    const reader = await openQwenUsageJsonlReader(input.info.path)
    try {
      const resume = allowResume
        ? await resolveQwenUsageParseCheckpoint(input.info.path, input.previous, reader)
        : null
      if (!resume) {
        // Full reread must reclaim events; keep append-only reservations only while resuming.
        input.releaseClaimedEventKeys()
      }
      const startOffset = resume?.parsedBytes ?? 0
      const accumulator = qwenUsageAggregation.createAccumulator()
      const ownedEventKeys = new Set(startOffset > 0 ? (input.previous?.ownedEventKeys ?? []) : [])
      const occurrencesByContentKey = new Map<string, number>()
      if (startOffset > 0 && input.previous) {
        for (const ownedKey of input.previous.ownedEventKeys) {
          const separator = ownedKey.lastIndexOf('#')
          if (separator <= 0) {
            continue
          }
          const contentKey = ownedKey.slice(0, separator)
          const occurrence = Number(ownedKey.slice(separator + 1))
          if (!Number.isFinite(occurrence)) {
            continue
          }
          const nextOccurrence = occurrence + 1
          const seen = occurrencesByContentKey.get(contentKey) ?? 0
          if (nextOccurrence > seen) {
            occurrencesByContentKey.set(contentKey, nextOccurrence)
          }
        }
      }
      const unresolvedSessionIds = new Set(
        startOffset > 0 ? (input.previous?.unresolvedSessionIds ?? []) : []
      )
      // Resume must keep deferred prefix claims until a full reread settles them.
      let deferredThisPass = startOffset > 0 && input.previous?.hasDeferredClaims === true
      let parsedBytes = startOffset
      let partialTailProducedEvent = false

      for await (const { line, endOffset, terminated } of readJsonlLinesFromOffset(
        input.info.path,
        startOffset,
        reader
      )) {
        const parsed = parseQwenTokenUsageLine(line, input.cwdBySession)
        if (terminated) {
          parsedBytes = endOffset
        } else if (parsed) {
          partialTailProducedEvent = true
        }
        if (!parsed) {
          continue
        }
        const occurrence = occurrencesByContentKey.get(parsed.eventKey) ?? 0
        occurrencesByContentKey.set(parsed.eventKey, occurrence + 1)
        const eventKey = eventKeyWithOccurrence(
          parsed.eventKey,
          occurrence,
          parsed.hasStableEventId
        )
        // Already counted in this file's projection (resume prefix or earlier duplicate id).
        if (ownedEventKeys.has(eventKey)) {
          continue
        }
        if (!input.claimEventKey(eventKey)) {
          deferredThisPass = true
          continue
        }
        ownedEventKeys.add(eventKey)
        if (parsed.cwd === null) {
          unresolvedSessionIds.add(parsed.sessionId)
        } else {
          unresolvedSessionIds.delete(parsed.sessionId)
        }
        const attributed = attributeUsageEvent(parsed, input.resolveWorktree)
        if (attributed) {
          const event = parsed.localDay ? { ...attributed, day: parsed.localDay } : attributed
          accumulator.add(event)
        }
      }

      if (!(await validateQwenUsageJsonlReader(reader, resume))) {
        await reader.handle.close()
        // Roll back this attempt before the full reread so another shard can claim correctly.
        input.releaseClaimedEventKeys()
        allowResume = false
        continue
      }

      const resumeStateSuppressed = partialTailProducedEvent
      const parseCheckpoint = resumeStateSuppressed
        ? null
        : await buildQwenUsageParseCheckpoint(
            input.info.path,
            parsedBytes,
            resume?.headDigest ?? null,
            reader
          )

      await reader.handle.close()

      if (startOffset > 0 && input.previous && input.retainPriorPrefixKey) {
        const lostPrefixKey = input.previous.ownedEventKeys.some(
          (eventKey) => ownedEventKeys.has(eventKey) && !input.retainPriorPrefixKey!(eventKey)
        )
        if (lostPrefixKey) {
          for (const eventKey of input.previous.ownedEventKeys) {
            if (!input.retainPriorPrefixKey(eventKey)) {
              ownedEventKeys.delete(eventKey)
            }
          }
          input.releaseClaimedEventKeys()
          allowResume = false
          continue
        }
      }

      const appended = accumulator.finalize()
      const merged =
        startOffset > 0 && input.previous
          ? mergeFileProjections(input.previous, appended)
          : appended

      return {
        path: input.info.path,
        mtimeMs: input.info.mtimeMs,
        size: input.info.size,
        ...merged,
        ownedEventKeys: [...ownedEventKeys],
        hasDeferredClaims: deferredThisPass,
        sessionCwd: null,
        inheritedCwd: null,
        parseCheckpoint,
        unresolvedSessionIds: [...unresolvedSessionIds]
      }
    } catch (error) {
      await reader.handle.close().catch(() => {})
      input.releaseClaimedEventKeys()
      throw error
    }
  }
  throw new Error(`Qwen usage shard changed while reading: ${input.info.path}`)
}

/**
 * Re-aggregate exactly the given owned keys with the same line rules as `parseQwenUsageFile`.
 * Null unless every requested key is found, so callers never accept a partial rebuild.
 */
export async function projectQwenUsageOwnedKeysFromFile(
  filePath: string,
  ownedKeys: ReadonlySet<string>,
  cwdBySession: ReadonlyMap<string, string | null>,
  resolveWorktree: UsageWorktreeResolver
): Promise<{
  sessions: QwenUsagePersistedFile['sessions']
  dailyAggregates: QwenUsagePersistedFile['dailyAggregates']
} | null> {
  if (ownedKeys.size === 0) {
    return { sessions: [], dailyAggregates: [] }
  }
  let reader: Awaited<ReturnType<typeof openQwenUsageJsonlReader>>
  try {
    reader = await openQwenUsageJsonlReader(filePath)
  } catch {
    return null
  }
  try {
    const accumulator = qwenUsageAggregation.createAccumulator()
    const occurrencesByContentKey = new Map<string, number>()
    const foundKeys = new Set<string>()
    // Unterminated tails count too: the normal parser accepts a valid final record without newline.
    for await (const { line } of readJsonlLinesFromOffset(filePath, 0, reader)) {
      const parsed = parseQwenTokenUsageLine(line, cwdBySession)
      if (!parsed) {
        continue
      }
      const occurrence = occurrencesByContentKey.get(parsed.eventKey) ?? 0
      occurrencesByContentKey.set(parsed.eventKey, occurrence + 1)
      const eventKey = eventKeyWithOccurrence(parsed.eventKey, occurrence, parsed.hasStableEventId)
      if (!ownedKeys.has(eventKey) || foundKeys.has(eventKey)) {
        continue
      }
      foundKeys.add(eventKey)
      const attributed = attributeUsageEvent(parsed, resolveWorktree)
      if (!attributed) {
        continue
      }
      const event = parsed.localDay ? { ...attributed, day: parsed.localDay } : attributed
      accumulator.add(event)
    }
    if (foundKeys.size !== ownedKeys.size || !(await validateQwenUsageJsonlReader(reader, null))) {
      return null
    }
    return accumulator.finalize()
  } catch {
    return null
  } finally {
    await reader.handle.close().catch(() => {})
  }
}
