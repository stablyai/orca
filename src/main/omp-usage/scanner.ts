import { stat } from 'node:fs/promises'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import { visitJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import {
  createUsageWorktreeResolver,
  type UsageWorktreeResolver
} from '../usage/worktree-attribution/usage-worktree-resolver'
import { addOmpCost } from './omp-usage-cost'
import { listOmpSessionLogFiles, type OmpSessionLogRef } from './omp-session-log-discovery'
import { parseOmpUsageLine, type OmpUsageParseContext } from './omp-usage-record-parser'
import type {
  OmpUsageAttributedEvent,
  OmpUsageDailyAggregate,
  OmpUsageMetric,
  OmpUsagePersistedFile,
  OmpUsageProcessedFile,
  OmpUsageSession
} from './types'

const YIELD_EVERY_FILES = 10
const STAT_BATCH_SIZE = 16

export const ompUsageAggregation = createUsageEventAggregation<
  OmpUsageAttributedEvent,
  OmpUsageMetric
>({
  metric: {
    empty: () => ({ estimatedCostUsd: null, cacheWriteInputTokens: 0, unpricedEventCount: 0 }),
    fromEvent: (event) => ({
      estimatedCostUsd: event.estimatedCostUsd,
      cacheWriteInputTokens: event.cacheWriteInputTokens,
      unpricedEventCount: event.estimatedCostUsd === null ? 1 : 0
    }),
    fold: (target, source) => {
      target.estimatedCostUsd = addOmpCost(target.estimatedCostUsd, source.estimatedCostUsd)
      target.cacheWriteInputTokens += source.cacheWriteInputTokens
      target.unpricedEventCount += source.unpricedEventCount
    }
  },
  cloneSessionForMerge: (session) => ({
    ...session,
    locationBreakdown: session.locationBreakdown.map((entry) => ({ ...entry })),
    modelBreakdown: session.modelBreakdown.map((entry) => ({ ...entry })),
    locationModelBreakdown: session.locationModelBreakdown.map((entry) => ({ ...entry }))
  })
})

type OmpSessionLogInfo = OmpSessionLogRef & OmpUsageProcessedFile

async function yieldToEventLoop(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

async function statSessionLog(ref: OmpSessionLogRef): Promise<OmpSessionLogInfo | null> {
  try {
    const fileStat = await stat(ref.path)
    return fileStat.isFile() ? { ...ref, mtimeMs: fileStat.mtimeMs, size: fileStat.size } : null
  } catch {
    // The transcript may vanish between listing and stat.
    return null
  }
}

export async function parseOmpUsageFile(input: {
  info: OmpUsageProcessedFile
  sessionId: string
  sharedWithPi: boolean
  resolveWorktree: UsageWorktreeResolver
  claimEventKey: (eventKey: string) => boolean
}): Promise<OmpUsagePersistedFile> {
  const context: OmpUsageParseContext = {
    sessionId: input.sessionId,
    cwd: null,
    isOmpLog: !input.sharedWithPi
  }
  const events: OmpUsageAttributedEvent[] = []
  const ownedEventKeys = new Set<string>()
  const occurrencesByContentKey = new Map<string, number>()
  let hasDeferredClaims = false
  // A later size change reparses incomplete JSON tail lines.
  await visitJsonlLinesFromOffset(input.info.path, 0, (line) => {
    const parsed = parseOmpUsageLine(line, context)
    if (!parsed) {
      return
    }
    // Ordinals distinguish identical records within one log while preserving fork-copy deduplication.
    const occurrence = occurrencesByContentKey.get(parsed.eventKey) ?? 0
    occurrencesByContentKey.set(parsed.eventKey, occurrence + 1)
    const eventKey = `${parsed.eventKey}#${occurrence}`
    if (!input.claimEventKey(eventKey)) {
      hasDeferredClaims = true
      return
    }
    ownedEventKeys.add(eventKey)
    const attributed = attributeUsageEvent(parsed, input.resolveWorktree)
    if (attributed) {
      events.push(attributed)
    }
  })
  return {
    path: input.info.path,
    mtimeMs: input.info.mtimeMs,
    size: input.info.size,
    // A Pi log counts nothing but keeps its claims, so an OMP fork does not count Pi's responses.
    ...ompUsageAggregation.aggregate(context.isOmpLog ? events : []),
    ownedEventKeys: [...ownedEventKeys],
    hasDeferredClaims
  }
}

export async function scanOmpUsageFiles(
  worktrees: UsageScanWorktreeRef[],
  previousProcessedFiles: OmpUsagePersistedFile[],
  onFilesScanned?: (count: number) => void,
  sessionsDirs?: string[]
): Promise<{
  processedFiles: OmpUsagePersistedFile[]
  sessions: OmpUsageSession[]
  dailyAggregates: OmpUsageDailyAggregate[]
}> {
  const refs = await listOmpSessionLogFiles(sessionsDirs)
  const previousByPath = new Map(previousProcessedFiles.map((file) => [file.path, file]))
  const resolveWorktree = await createUsageWorktreeResolver(worktrees)

  const logs: OmpSessionLogInfo[] = []
  for (let start = 0; start < refs.length; start += STAT_BATCH_SIZE) {
    const batch = refs.slice(start, start + STAT_BATCH_SIZE)
    for (const info of await Promise.all(batch.map((ref) => statSessionLog(ref)))) {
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
  const isStatUnchanged = (log: OmpSessionLogInfo): boolean => {
    const previous = previousByPath.get(log.path)
    const mustReclaimDeferred = lostOwnerPath && previous?.hasDeferredClaims !== false
    return (
      previous !== undefined &&
      !mustReclaimDeferred &&
      previous.mtimeMs === log.mtimeMs &&
      previous.size === log.size
    )
  }

  const eventOwnerByKey = new Map<string, string>()
  // Register retained ownership before reparsing so other files cannot steal claims.
  for (const log of logs) {
    if (isStatUnchanged(log)) {
      for (const eventKey of previousByPath.get(log.path)?.ownedEventKeys ?? []) {
        if (!eventOwnerByKey.has(eventKey)) {
          eventOwnerByKey.set(eventKey, log.path)
        }
      }
    }
  }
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

  const processedFiles: OmpUsagePersistedFile[] = []
  let parsedCount = 0
  for (const log of logs) {
    const previous = previousByPath.get(log.path)
    if (previous && isStatUnchanged(log)) {
      processedFiles.push(previous)
      continue
    }
    const claimed: string[] = []
    const claim = claimFor(log.path)
    try {
      processedFiles.push(
        await parseOmpUsageFile({
          info: log,
          sessionId: log.sessionId,
          sharedWithPi: log.sharedWithPi,
          resolveWorktree,
          claimEventKey: (eventKey) => {
            const owned = claim(eventKey)
            if (owned) {
              claimed.push(eventKey)
            }
            return owned
          }
        })
      )
    } catch {
      // Release claims so later fork copies still count events this unreadable log dropped.
      for (const eventKey of claimed) {
        if (eventOwnerByKey.get(eventKey) === log.path) {
          eventOwnerByKey.delete(eventKey)
        }
      }
    }
    onFilesScanned?.(1)
    parsedCount++
    if (parsedCount % YIELD_EVERY_FILES === 0) {
      await yieldToEventLoop()
    }
  }

  const sessionsById = new Map<string, OmpUsageSession>()
  const dailyByKey = new Map<string, OmpUsageDailyAggregate>()
  for (const processed of processedFiles) {
    ompUsageAggregation.mergeSessions(sessionsById, processed.sessions)
    ompUsageAggregation.mergeDailyAggregates(dailyByKey, processed.dailyAggregates)
  }

  return {
    processedFiles,
    sessions: ompUsageAggregation.finalizeSessions(sessionsById),
    dailyAggregates: ompUsageAggregation.sortDailyAggregates(dailyByKey)
  }
}
