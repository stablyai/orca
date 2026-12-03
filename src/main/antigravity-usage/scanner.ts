import { yieldToEventLoop } from '../../shared/concurrency/event-loop-yield'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import { createUsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import {
  discoverAntigravityDataRoots,
  discoverAntigravityUsageSources
} from './antigravity-data-discovery'
import { readAntigravityConversationDatabase } from './antigravity-db-reader'
import { parseAntigravityTranscriptFile } from './antigravity-transcript-parser'
import { buildAntigravityWorkspaceIndex } from './antigravity-workspace-lookup'
import type {
  AntigravityUsageAttributedEvent,
  AntigravityUsageDailyAggregate,
  AntigravityUsageMetric,
  AntigravityUsagePersistedFile,
  AntigravityUsageProcessedFile,
  AntigravityUsageSession
} from './types'

const YIELD_EVERY_FILES = 10

function emptyMetric(): AntigravityUsageMetric {
  return {
    cacheWriteInputTokens: 0,
    longContextInputTokens: 0,
    longContextCachedInputTokens: 0,
    longContextCacheWriteInputTokens: 0,
    longContextOutputTokens: 0
  }
}

export const antigravityUsageAggregation = createUsageEventAggregation<
  AntigravityUsageAttributedEvent,
  AntigravityUsageMetric
>({
  metric: {
    empty: emptyMetric,
    fromEvent: (event) => ({
      cacheWriteInputTokens: event.cacheWriteInputTokens,
      longContextInputTokens: event.longContextInputTokens,
      longContextCachedInputTokens: event.longContextCachedInputTokens,
      longContextCacheWriteInputTokens: event.longContextCacheWriteInputTokens,
      longContextOutputTokens: event.longContextOutputTokens
    }),
    fold: (target, source) => {
      target.cacheWriteInputTokens += source.cacheWriteInputTokens
      target.longContextInputTokens += source.longContextInputTokens
      target.longContextCachedInputTokens += source.longContextCachedInputTokens
      target.longContextCacheWriteInputTokens += source.longContextCacheWriteInputTokens
      target.longContextOutputTokens += source.longContextOutputTokens
    }
  },
  cloneSessionForMerge: (session) => ({
    ...session,
    locationBreakdown: session.locationBreakdown.map((entry) => ({ ...entry })),
    modelBreakdown: session.modelBreakdown.map((entry) => ({ ...entry })),
    locationModelBreakdown: session.locationModelBreakdown.map((entry) => ({ ...entry }))
  })
})

function hasPersistedUsage(entry: {
  sessions: readonly unknown[]
  dailyAggregates: readonly unknown[]
}): boolean {
  return entry.sessions.length > 0 || entry.dailyAggregates.length > 0
}

function isSourceUnchanged(
  previous: AntigravityUsagePersistedFile | undefined,
  current: AntigravityUsageProcessedFile,
  resolvedCwd: string | null,
  rootSessionId: string
): boolean {
  return (
    previous !== undefined &&
    previous.kind === current.kind &&
    previous.mtimeMs === current.mtimeMs &&
    previous.size === current.size &&
    previous.walMtimeMs === current.walMtimeMs &&
    previous.walSize === current.walSize &&
    previous.resolvedCwd === resolvedCwd &&
    previous.rootSessionId === rootSessionId
  )
}

export async function scanAntigravityUsageFiles(
  worktrees: UsageScanWorktreeRef[],
  previousProcessedFiles: AntigravityUsagePersistedFile[],
  onFilesScanned?: (count: number) => void,
  options: {
    additionalDataDirs?: readonly string[]
    overrideDataDirs?: readonly string[]
  } = {}
): Promise<{
  processedFiles: AntigravityUsagePersistedFile[]
  sessions: AntigravityUsageSession[]
  dailyAggregates: AntigravityUsageDailyAggregate[]
}> {
  const dataRoots = await discoverAntigravityDataRoots(options)
  if (dataRoots.length === 0) {
    return { processedFiles: [], sessions: [], dailyAggregates: [] }
  }

  const [sources, workspaceIndex, resolveWorktree] = await Promise.all([
    discoverAntigravityUsageSources(dataRoots),
    buildAntigravityWorkspaceIndex(dataRoots),
    createUsageWorktreeResolver(worktrees)
  ])

  const previousByPath = new Map(previousProcessedFiles.map((file) => [file.path, file]))
  const knownModels = new Map<number, string>()
  for (const file of previousProcessedFiles) {
    for (const [modelId, modelName] of file.learnedModels ?? []) {
      if (!knownModels.has(modelId)) {
        knownModels.set(modelId, modelName)
      }
    }
  }

  // Selection rule per conversationId:
  // 1. Roots are ordered by priority (live roots first, `antigravity-backup` last).
  // 2. SQLite DBs run before plaintext transcripts so richer DB token fields win.
  // 3. The first source with usage for a conversationId claims it; duplicate copies in
  //    lower-priority roots (e.g. `antigravity-backup`) and transcript fallbacks are skipped.
  const dbSources = sources.filter((source) => source.kind === 'db')
  const transcriptSources = sources.filter((source) => source.kind === 'transcript')

  const processedByPath = new Map<string, AntigravityUsagePersistedFile>()
  const conversationsWithUsage = new Set<string>()
  let scannedCount = 0

  for (const source of dbSources) {
    if (conversationsWithUsage.has(source.conversationId)) {
      continue
    }
    const attribution = workspaceIndex.resolve(source.conversationId)
    const previous = previousByPath.get(source.path)
    if (
      previous &&
      isSourceUnchanged(previous, source, attribution.cwd, attribution.rootSessionId)
    ) {
      processedByPath.set(source.path, previous)
      if (hasPersistedUsage(previous)) {
        conversationsWithUsage.add(source.conversationId)
      }
      continue
    }

    try {
      const readResult = await readAntigravityConversationDatabase({
        dbPath: source.path,
        sessionId: attribution.rootSessionId,
        cwd: attribution.cwd,
        fallbackTimestampMs: source.walMtimeMs ?? source.mtimeMs,
        knownModels
      })
      const attributedEvents: AntigravityUsageAttributedEvent[] = []
      const learnedModels: [number, string][] = []
      if (readResult) {
        for (const [modelId, modelName] of readResult.learnedModels) {
          knownModels.set(modelId, modelName)
          learnedModels.push([modelId, modelName])
        }
        for (const event of readResult.events) {
          const attributed = attributeUsageEvent(event, resolveWorktree)
          if (attributed) {
            attributedEvents.push(attributed)
          }
        }
      }
      const aggregated = antigravityUsageAggregation.aggregate(attributedEvents)
      const persisted: AntigravityUsagePersistedFile = {
        ...source,
        ...aggregated,
        resolvedCwd: attribution.cwd,
        rootSessionId: attribution.rootSessionId,
        learnedModels
      }
      processedByPath.set(source.path, persisted)
      if (hasPersistedUsage(aggregated)) {
        conversationsWithUsage.add(source.conversationId)
      }
    } catch {
      // Retain the previous projection (with its old fingerprint) on transient read failure so
      // previously counted usage is not dropped and the next scan retries reading this DB.
      if (previous) {
        processedByPath.set(source.path, previous)
        if (hasPersistedUsage(previous)) {
          conversationsWithUsage.add(source.conversationId)
        }
      }
    }

    onFilesScanned?.(1)
    scannedCount++
    if (scannedCount % YIELD_EVERY_FILES === 0) {
      await yieldToEventLoop()
    }
  }

  for (const source of transcriptSources) {
    if (conversationsWithUsage.has(source.conversationId)) {
      continue
    }
    const attribution = workspaceIndex.resolve(source.conversationId)
    const previous = previousByPath.get(source.path)
    if (
      previous &&
      isSourceUnchanged(previous, source, attribution.cwd, attribution.rootSessionId)
    ) {
      processedByPath.set(source.path, previous)
      if (hasPersistedUsage(previous)) {
        conversationsWithUsage.add(source.conversationId)
      }
      continue
    }

    try {
      const parsedEvents = await parseAntigravityTranscriptFile({
        filePath: source.path,
        sessionId: attribution.rootSessionId,
        cwd: attribution.cwd
      })
      const attributedEvents: AntigravityUsageAttributedEvent[] = []
      for (const event of parsedEvents) {
        const attributed = attributeUsageEvent(event, resolveWorktree)
        if (attributed) {
          attributedEvents.push(attributed)
        }
      }
      const aggregated = antigravityUsageAggregation.aggregate(attributedEvents)
      processedByPath.set(source.path, {
        ...source,
        ...aggregated,
        resolvedCwd: attribution.cwd,
        rootSessionId: attribution.rootSessionId,
        learnedModels: []
      })
      if (hasPersistedUsage(aggregated)) {
        conversationsWithUsage.add(source.conversationId)
      }
    } catch {
      // Retain the previous projection (with its old fingerprint) on transient read failure so
      // previously counted usage is not dropped and the next scan retries reading this file.
      if (previous) {
        processedByPath.set(source.path, previous)
        if (hasPersistedUsage(previous)) {
          conversationsWithUsage.add(source.conversationId)
        }
      }
    }

    onFilesScanned?.(1)
    scannedCount++
    if (scannedCount % YIELD_EVERY_FILES === 0) {
      await yieldToEventLoop()
    }
  }

  const processedFiles: AntigravityUsagePersistedFile[] = []
  const sessionsById = new Map<string, AntigravityUsageSession>()
  const dailyByKey = new Map<string, AntigravityUsageDailyAggregate>()
  for (const source of sources) {
    const processed = processedByPath.get(source.path)
    if (!processed) {
      continue
    }
    processedFiles.push(processed)
    antigravityUsageAggregation.mergeSessions(sessionsById, processed.sessions)
    antigravityUsageAggregation.mergeDailyAggregates(dailyByKey, processed.dailyAggregates)
  }

  return {
    processedFiles,
    sessions: antigravityUsageAggregation.finalizeSessions(sessionsById),
    dailyAggregates: antigravityUsageAggregation.sortDailyAggregates(dailyByKey)
  }
}
