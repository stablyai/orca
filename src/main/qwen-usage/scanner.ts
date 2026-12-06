import { stat } from 'node:fs/promises'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import { readJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import {
  createUsageWorktreeResolver,
  type UsageWorktreeResolver
} from '../usage/worktree-attribution/usage-worktree-resolver'
import { buildQwenSessionCwdIndex } from './qwen-session-cwd-index'
import { resolveQwenScanRoots } from '../../shared/agent-usage/analytics/qwen-usage-path'
import { listQwenTokenUsageFiles, type QwenTokenUsageFileRef } from './qwen-token-usage-discovery'
import { parseQwenTokenUsageLine } from './qwen-token-usage-parser'
import {
  buildQwenUsageParseCheckpoint,
  openQwenUsageJsonlReader,
  resolveQwenUsageParseCheckpoint,
  validateQwenUsageJsonlReader
} from './qwen-usage-parse-resume'
import { eventKeyWithOccurrence, mergeFileProjections, qwenUsageAggregation } from './scanner-reuse'
import type {
  QwenUsageDailyAggregate,
  QwenUsagePersistedFile,
  QwenUsageProcessedFile,
  QwenUsageSession
} from './types'

// Re-export aggregation so existing importers keep a stable path.
export { qwenUsageAggregation } from './scanner-reuse'

const YIELD_EVERY_FILES = 10

type QwenTokenUsageFileInfo = QwenTokenUsageFileRef & QwenUsageProcessedFile

type QwenUsageFileParseInput = {
  info: QwenUsageProcessedFile
  cwdBySession: ReadonlyMap<string, string | null>
  resolveWorktree: UsageWorktreeResolver
  claimEventKey: (eventKey: string) => boolean
  previous?: QwenUsagePersistedFile
}

async function yieldToEventLoop(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

async function statTokenUsageFile(
  ref: QwenTokenUsageFileRef
): Promise<QwenTokenUsageFileInfo | null> {
  try {
    const fileStat = await stat(ref.path)
    return fileStat.isFile() ? { ...ref, mtimeMs: fileStat.mtimeMs, size: fileStat.size } : null
  } catch {
    return null
  }
}

export async function parseQwenUsageFile(
  input: QwenUsageFileParseInput
): Promise<QwenUsagePersistedFile> {
  for (;;) {
    const reader = await openQwenUsageJsonlReader(input.info.path)
    try {
      const resume = await resolveQwenUsageParseCheckpoint(input.info.path, input.previous, reader)
      const startOffset = resume?.parsedBytes ?? 0
      const accumulator = qwenUsageAggregation.createAccumulator()
      const ownedEventKeys = new Set(startOffset > 0 ? (input.previous?.ownedEventKeys ?? []) : [])
      const occurrencesByContentKey = new Map<string, number>()
      const unresolvedSessionIds = new Set(
        startOffset > 0 ? (input.previous?.unresolvedSessionIds ?? []) : []
      )
      let hasDeferredClaims = input.previous?.hasDeferredClaims ?? false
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
          hasDeferredClaims = true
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
        hasDeferredClaims,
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
}

function indexNowResolvesSessions(
  previous: QwenUsagePersistedFile,
  cwdBySession: ReadonlyMap<string, string | null>
): boolean {
  return (previous.unresolvedSessionIds ?? []).some((sessionId) => {
    const cwd = cwdBySession.get(sessionId)
    return cwd !== undefined && cwd !== null
  })
}

export async function scanQwenUsageFiles(
  worktrees: UsageScanWorktreeRef[],
  previousProcessedFiles: QwenUsagePersistedFile[],
  onFilesScanned?: (count: number) => void,
  qwenHomes?: readonly string[]
): Promise<{
  processedFiles: QwenUsagePersistedFile[]
  sessions: QwenUsageSession[]
  dailyAggregates: QwenUsageDailyAggregate[]
}> {
  const roots = qwenHomes && qwenHomes.length > 0 ? qwenHomes : resolveQwenScanRoots()
  const refs = await listQwenTokenUsageFiles(roots)
  const previousByPath = new Map(previousProcessedFiles.map((file) => [file.path, file]))
  const resolveWorktree = await createUsageWorktreeResolver(worktrees)

  const files: QwenTokenUsageFileInfo[] = []
  for (const [index, ref] of refs.entries()) {
    const info = await statTokenUsageFile(ref)
    if (info) {
      files.push(info)
    }
    if ((index + 1) % YIELD_EVERY_FILES === 0) {
      await yieldToEventLoop()
    }
  }

  const currentPaths = new Set(files.map((file) => file.path))
  const lostOwnerPath = previousProcessedFiles.some(
    (file) => !currentPaths.has(file.path) && file.ownedEventKeys.length > 0
  )
  const eventOwnerByKey = new Map<string, string>()
  const claimFor =
    (path: string) =>
    (eventKey: string): boolean => {
      const owner = eventOwnerByKey.get(eventKey)
      if (owner !== undefined && owner !== path) {
        return false
      }
      eventOwnerByKey.set(eventKey, path)
      return true
    }

  const needsParsing = (file: QwenTokenUsageFileInfo): boolean => {
    const previous = previousByPath.get(file.path)
    if (!previous) {
      return true
    }
    const mustReclaimDeferred = lostOwnerPath && previous.hasDeferredClaims !== false
    if (mustReclaimDeferred) {
      return true
    }
    if (previous.mtimeMs !== file.mtimeMs || previous.size !== file.size) {
      return true
    }
    return false
  }

  const mayNeedAttributionRefresh = previousProcessedFiles.some(
    (file) => (file.unresolvedSessionIds?.length ?? 0) > 0
  )
  const anyNeedsParsing = files.some(needsParsing) || mayNeedAttributionRefresh
  const cwdIndex = anyNeedsParsing ? await buildQwenSessionCwdIndex(roots) : null
  const cwdBySession = cwdIndex?.cwdBySession ?? new Map<string, string | null>()
  const cwdIndexFingerprint = cwdIndex?.fingerprint ?? ''

  const isStatUnchanged = (file: QwenTokenUsageFileInfo): boolean => {
    const previous = previousByPath.get(file.path)
    if (!previous || needsParsing(file)) {
      return false
    }
    if (indexNowResolvesSessions(previous, cwdBySession)) {
      return false
    }
    if (
      (previous.unresolvedSessionIds?.length ?? 0) > 0 &&
      previous.cwdIndexFingerprint !== cwdIndexFingerprint
    ) {
      return false
    }
    return true
  }

  for (const file of files) {
    if (isStatUnchanged(file)) {
      for (const eventKey of previousByPath.get(file.path)?.ownedEventKeys ?? []) {
        if (!eventOwnerByKey.has(eventKey)) {
          eventOwnerByKey.set(eventKey, file.path)
        }
      }
    }
  }

  const processedByPath = new Map<string, QwenUsagePersistedFile>()
  let parsedCount = 0
  for (const file of files) {
    const previous = previousByPath.get(file.path)
    if (previous && isStatUnchanged(file)) {
      processedByPath.set(file.path, {
        ...previous,
        cwdIndexFingerprint: previous.cwdIndexFingerprint ?? cwdIndexFingerprint
      })
      continue
    }
    try {
      const attributionRefresh = previous ? indexNowResolvesSessions(previous, cwdBySession) : false
      // Worktree reread markers and deferred reclaim need a full parse, not append-only resume.
      const mustFullReparse =
        attributionRefresh ||
        (previous !== undefined &&
          (previous.mtimeMs < 0 ||
            previous.size < 0 ||
            (lostOwnerPath && previous.hasDeferredClaims !== false)))
      const previousForParse =
        attributionRefresh || !previous
          ? undefined
          : mustFullReparse
            ? { ...previous, parseCheckpoint: null }
            : previous
      const processed = await parseQwenUsageFile({
        info: file,
        cwdBySession,
        resolveWorktree,
        claimEventKey: claimFor(file.path),
        previous: previousForParse
      })
      processedByPath.set(file.path, {
        ...processed,
        cwdIndexFingerprint
      })
    } catch {
      // Drop claims from the failed attempt so another shard can still own those events.
      for (const [eventKey, owner] of eventOwnerByKey) {
        if (owner === file.path) {
          eventOwnerByKey.delete(eventKey)
        }
      }
      // Retry vanished or unreadable shards on the next scan.
    }
    onFilesScanned?.(1)
    parsedCount++
    if (parsedCount % YIELD_EVERY_FILES === 0) {
      await yieldToEventLoop()
    }
  }

  const processedFiles: QwenUsagePersistedFile[] = []
  const sessionsById = new Map<string, QwenUsageSession>()
  const dailyByKey = new Map<string, QwenUsageDailyAggregate>()
  for (const file of files) {
    const processed = processedByPath.get(file.path)
    if (!processed) {
      continue
    }
    processedFiles.push(processed)
    qwenUsageAggregation.mergeSessions(sessionsById, processed.sessions)
    qwenUsageAggregation.mergeDailyAggregates(dailyByKey, processed.dailyAggregates)
  }

  return {
    processedFiles,
    sessions: qwenUsageAggregation.finalizeSessions(sessionsById),
    dailyAggregates: qwenUsageAggregation.sortDailyAggregates(dailyByKey)
  }
}
