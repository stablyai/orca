import { stat } from 'node:fs/promises'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import { visitJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import {
  createUsageWorktreeResolver,
  type UsageWorktreeResolver
} from '../usage/worktree-attribution/usage-worktree-resolver'
import { listPiSessionLogFiles, type PiSessionLogRef } from './pi-session-log-discovery'
import { parsePiUsageLine, type PiUsageParseContext } from './pi-usage-record-parser'
import { addPiUsageCost } from './snapshot-rollups'
import type {
  PiUsageAttributedEvent,
  PiUsageDailyAggregate,
  PiUsageMetric,
  PiUsagePersistedFile,
  PiUsageProcessedFile,
  PiUsageSession
} from './types'

const YIELD_EVERY_FILES = 10

const piUsageAggregation = createUsageEventAggregation<PiUsageAttributedEvent, PiUsageMetric>({
  metric: {
    empty: () => ({ estimatedCostUsd: null, unpricedEvents: 0 }),
    fromEvent: (event) => ({
      estimatedCostUsd: event.estimatedCostUsd,
      unpricedEvents: event.estimatedCostUsd === null ? 1 : 0
    }),
    fold: (target, source) => {
      target.estimatedCostUsd = addPiUsageCost(target.estimatedCostUsd, source.estimatedCostUsd)
      target.unpricedEvents += source.unpricedEvents
    }
  },
  cloneSessionForMerge: (session) => ({
    ...session,
    locationBreakdown: session.locationBreakdown.map((entry) => ({ ...entry })),
    modelBreakdown: session.modelBreakdown.map((entry) => ({ ...entry })),
    locationModelBreakdown: session.locationModelBreakdown.map((entry) => ({ ...entry }))
  })
})

type PiSessionLogInfo = PiSessionLogRef & PiUsageProcessedFile

type PiUsageFileParseInput = {
  info: PiSessionLogInfo
  resolveWorktree: UsageWorktreeResolver
  claimEventKey: (eventKey: string) => boolean
}

async function yieldToEventLoop(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

async function statSessionLog(ref: PiSessionLogRef): Promise<PiSessionLogInfo | null> {
  try {
    const fileStat = await stat(ref.path)
    return fileStat.isFile() ? { ...ref, mtimeMs: fileStat.mtimeMs, size: fileStat.size } : null
  } catch {
    // Session files may vanish while Pi prunes them.
    return null
  }
}

async function parsePiUsageFile(input: PiUsageFileParseInput): Promise<PiUsagePersistedFile | null> {
  const context: PiUsageParseContext = {
    sessionId: input.info.sessionId,
    cwd: null,
    currentProvider: null,
    currentModel: null,
    isOmpLog: false
  }
  const events: PiUsageAttributedEvent[] = []
  const ownedEventKeys = new Set<string>()
  const occurrencesByContentKey = new Map<string, number>()
  let hasDeferredClaims = false
  let aborted = false
  // A later size change reparses incomplete JSON tail lines.
  await visitJsonlLinesFromOffset(input.info.path, 0, (line) => {
    if (aborted) {
      return
    }
    for (const parsed of parsePiUsageLine(line, context)) {
      // Ordinals distinguish identical records within one log while preserving fork-copy deduplication.
      const occurrence = occurrencesByContentKey.get(parsed.eventKey) ?? 0
      occurrencesByContentKey.set(parsed.eventKey, occurrence + 1)
      const eventKey = `${parsed.eventKey}#${occurrence}`
      if (!input.claimEventKey(eventKey)) {
        hasDeferredClaims = true
        continue
      }
      ownedEventKeys.add(eventKey)
      const attributed = attributeUsageEvent(parsed, input.resolveWorktree)
      if (attributed) {
        events.push(attributed)
      }
    }
    if (context.isOmpLog) {
      aborted = true
    }
  })
  if (context.isOmpLog) {
    // OMP wrote this log; counting it would report another agent's usage as Pi's.
    return null
  }
  return {
    path: input.info.path,
    mtimeMs: input.info.mtimeMs,
    size: input.info.size,
    ...piUsageAggregation.aggregate(events),
    ownedEventKeys: [...ownedEventKeys],
    hasDeferredClaims,
    sessionCwd: context.cwd,
    // Pi logs carry no parent-session inheritance; kept for cache-shape parity with Muse.
    inheritedCwd: null
  }
}

export async function scanPiUsageFiles(
  worktrees: UsageScanWorktreeRef[],
  previousProcessedFiles: PiUsagePersistedFile[],
  onFilesScanned?: (count: number) => void,
  sessionsDir?: string
): Promise<{
  processedFiles: PiUsagePersistedFile[]
  sessions: PiUsageSession[]
  dailyAggregates: PiUsageDailyAggregate[]
}> {
  const refs = await listPiSessionLogFiles(sessionsDir)
  const previousByPath = new Map(previousProcessedFiles.map((file) => [file.path, file]))
  const resolveWorktree = await createUsageWorktreeResolver(worktrees)

  const STAT_BATCH_SIZE = 16
  const logs: PiSessionLogInfo[] = []
  for (let start = 0; start < refs.length; start += STAT_BATCH_SIZE) {
    const batch = refs.slice(start, start + STAT_BATCH_SIZE)
    const infos = await Promise.all(batch.map((ref) => statSessionLog(ref)))
    for (const info of infos) {
      if (info) {
        logs.push(info)
      }
    }
    if ((start + batch.length) % YIELD_EVERY_FILES < batch.length) {
      await yieldToEventLoop()
    }
  }

  const currentPaths = new Set(logs.map((log) => log.path))
  // Deleted owners free claims; reparse only files that previously deferred to them.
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

  const isStatUnchanged = (log: PiSessionLogInfo): boolean => {
    const previous = previousByPath.get(log.path)
    const mustReclaimDeferred = lostOwnerPath && previous?.hasDeferredClaims !== false
    return (
      previous !== undefined &&
      !mustReclaimDeferred &&
      previous.mtimeMs === log.mtimeMs &&
      previous.size === log.size
    )
  }

  for (const log of logs) {
    if (isStatUnchanged(log)) {
      for (const eventKey of previousByPath.get(log.path)?.ownedEventKeys ?? []) {
        if (!eventOwnerByKey.has(eventKey)) {
          eventOwnerByKey.set(eventKey, log.path)
        }
      }
    }
  }

  const processedByPath = new Map<string, PiUsagePersistedFile>()
  let parsedCount = 0
  for (const log of logs) {
    const previous = previousByPath.get(log.path)
    if (previous && isStatUnchanged(log)) {
      processedByPath.set(log.path, previous)
      continue
    }
    try {
      const processed = await parsePiUsageFile({
        info: log,
        resolveWorktree,
        claimEventKey: claimFor(log.path)
      })
      if (processed) {
        processedByPath.set(log.path, processed)
      }
    } catch {
      // Retry vanished or unreadable logs on the next scan.
    }
    onFilesScanned?.(1)
    parsedCount++
    if (parsedCount % YIELD_EVERY_FILES === 0) {
      await yieldToEventLoop()
    }
  }

  const processedFiles: PiUsagePersistedFile[] = []
  const sessionsById = new Map<string, PiUsageSession>()
  const dailyByKey = new Map<string, PiUsageDailyAggregate>()
  for (const log of logs) {
    const processed = processedByPath.get(log.path)
    if (!processed) {
      continue
    }
    processedFiles.push(processed)
    piUsageAggregation.mergeSessions(sessionsById, processed.sessions)
    piUsageAggregation.mergeDailyAggregates(dailyByKey, processed.dailyAggregates)
  }

  return {
    processedFiles,
    sessions: piUsageAggregation.finalizeSessions(sessionsById),
    dailyAggregates: piUsageAggregation.sortDailyAggregates(dailyByKey)
  }
}
