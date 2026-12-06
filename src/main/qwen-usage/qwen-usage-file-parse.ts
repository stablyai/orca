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
import { eventKeyWithOccurrence, mergeFileProjections, qwenUsageAggregation } from './scanner-reuse'
import type { QwenUsagePersistedFile, QwenUsageProcessedFile } from './types'

export type QwenUsageFileParseInput = {
  info: QwenUsageProcessedFile
  cwdBySession: ReadonlyMap<string, string | null>
  resolveWorktree: UsageWorktreeResolver
  claimEventKey: (eventKey: string) => boolean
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
      const startOffset = resume?.parsedBytes ?? 0
      const accumulator = qwenUsageAggregation.createAccumulator()
      const ownedEventKeys = new Set(startOffset > 0 ? (input.previous?.ownedEventKeys ?? []) : [])
      const occurrencesByContentKey = new Map<string, number>()
      const unresolvedSessionIds = new Set(
        startOffset > 0 ? (input.previous?.unresolvedSessionIds ?? []) : []
      )
      // Only this pass's deferred claims stick; a clean reclaim must clear the sticky flag.
      let deferredThisPass = false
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
      throw error
    }
  }
  throw new Error(`Qwen usage shard changed while reading: ${input.info.path}`)
}
