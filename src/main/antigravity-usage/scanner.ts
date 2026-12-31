import { stat } from 'node:fs/promises'
import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import { visitJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import {
  createUsageWorktreeResolver,
  type UsageWorktreeResolver
} from '../usage/worktree-attribution/usage-worktree-resolver'
import {
  listAntigravityTranscriptFiles,
  resolveAntigravityConversationCwds,
  type AntigravityDiscoveryRoots,
  type AntigravityTranscriptRef
} from './antigravity-session-log-discovery'
import { parseAntigravityUsageLine } from './antigravity-usage-record-parser'
import type {
  AntigravityUsageAttributedEvent,
  AntigravityUsageDailyAggregate,
  AntigravityUsageMetric,
  AntigravityUsagePersistedFile,
  AntigravityUsageProcessedFile,
  AntigravityUsageSession
} from './types'

const YIELD_EVERY_FILES = 10

export const antigravityUsageAggregation = createUsageEventAggregation<
  AntigravityUsageAttributedEvent,
  AntigravityUsageMetric
>({
  metric: { empty: () => ({}), fromEvent: () => ({}), fold: () => {} },
  cloneSessionForMerge: (session) => ({
    ...session,
    locationBreakdown: session.locationBreakdown.map((entry) => ({ ...entry })),
    modelBreakdown: session.modelBreakdown.map((entry) => ({ ...entry })),
    locationModelBreakdown: session.locationModelBreakdown.map((entry) => ({ ...entry }))
  })
})

type AntigravityTranscriptInfo = AntigravityTranscriptRef & AntigravityUsageProcessedFile

type AntigravityUsageFileParseInput = {
  info: AntigravityUsageProcessedFile
  conversationId: string
  sessionCwd: string | null
  resolveWorktree: UsageWorktreeResolver
  claimEventKey: (eventKey: string) => boolean
}

async function yieldToEventLoop(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

async function statTranscript(ref: AntigravityTranscriptRef): Promise<AntigravityTranscriptInfo | null> {
  try {
    const fileStat = await stat(ref.path)
    return fileStat.isFile() ? { ...ref, mtimeMs: fileStat.mtimeMs, size: fileStat.size } : null
  } catch {
    return null
  }
}

export async function parseAntigravityUsageFile(
  input: AntigravityUsageFileParseInput
): Promise<AntigravityUsagePersistedFile> {
  const events: AntigravityUsageAttributedEvent[] = []
  const ownedEventKeys = new Set<string>()
  let hasDeferredClaims = false

  await visitJsonlLinesFromOffset(input.info.path, 0, (line) => {
    const parsed = parseAntigravityUsageLine(line, input.conversationId, input.sessionCwd)
    if (!parsed) {
      return
    }
    if (!input.claimEventKey(parsed.eventKey)) {
      hasDeferredClaims = true
      return
    }
    ownedEventKeys.add(parsed.eventKey)
    const attributed = attributeUsageEvent(parsed, input.resolveWorktree)
    if (attributed) {
      events.push(attributed)
    }
  })

  return {
    path: input.info.path,
    mtimeMs: input.info.mtimeMs,
    size: input.info.size,
    ...antigravityUsageAggregation.aggregate(events),
    ownedEventKeys: [...ownedEventKeys],
    hasDeferredClaims,
    sessionCwd: input.sessionCwd
  }
}

export async function scanAntigravityUsageFiles(
  worktrees: UsageScanWorktreeRef[],
  previousProcessedFiles: AntigravityUsagePersistedFile[],
  onFilesScanned?: (count: number) => void,
  roots: AntigravityDiscoveryRoots = {}
): Promise<{
  processedFiles: AntigravityUsagePersistedFile[]
  sessions: AntigravityUsageSession[]
  dailyAggregates: AntigravityUsageDailyAggregate[]
}> {
  const refs = await listAntigravityTranscriptFiles(roots)
  const cwdByConversationId = await resolveAntigravityConversationCwds(refs)
  const previousByPath = new Map(previousProcessedFiles.map((file) => [file.path, file]))
  const resolveWorktree = await createUsageWorktreeResolver(worktrees)

  const STAT_BATCH_SIZE = 16
  const logs: AntigravityTranscriptInfo[] = []
  for (let start = 0; start < refs.length; start += STAT_BATCH_SIZE) {
    const batch = refs.slice(start, start + STAT_BATCH_SIZE)
    const infos = await Promise.all(batch.map((ref) => statTranscript(ref)))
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

  const isStatUnchanged = (log: AntigravityTranscriptInfo, sessionCwd: string | null): boolean => {
    const previous = previousByPath.get(log.path)
    const mustReclaimDeferred = lostOwnerPath && previous?.hasDeferredClaims !== false
    return (
      previous !== undefined &&
      !mustReclaimDeferred &&
      previous.mtimeMs === log.mtimeMs &&
      previous.size === log.size &&
      previous.sessionCwd === sessionCwd
    )
  }

  const processedByPath = new Map<string, AntigravityUsagePersistedFile>()
  const toParse: { log: AntigravityTranscriptInfo; sessionCwd: string | null }[] = []

  for (const log of logs) {
    const sessionCwd = cwdByConversationId.get(log.conversationId) ?? null
    const previous = previousByPath.get(log.path)
    if (previous && isStatUnchanged(log, sessionCwd)) {
      processedByPath.set(log.path, previous)
      for (const eventKey of previous.ownedEventKeys) {
        if (!eventOwnerByKey.has(eventKey)) {
          eventOwnerByKey.set(eventKey, log.path)
        }
      }
    } else {
      toParse.push({ log, sessionCwd })
    }
  }

  let parsedCount = 0
  for (const { log, sessionCwd } of toParse) {
    try {
      processedByPath.set(
        log.path,
        await parseAntigravityUsageFile({
          info: log,
          conversationId: log.conversationId,
          sessionCwd,
          resolveWorktree,
          claimEventKey: claimFor(log.path)
        })
      )
    } catch {
      // Retry vanished or unreadable logs on the next scan.
    }
    onFilesScanned?.(1)
    parsedCount++
    if (parsedCount % YIELD_EVERY_FILES === 0) {
      await yieldToEventLoop()
    }
  }

  const processedFiles: AntigravityUsagePersistedFile[] = []
  const sessionsById = new Map<string, AntigravityUsageSession>()
  const dailyByKey = new Map<string, AntigravityUsageDailyAggregate>()
  for (const log of logs) {
    const processed = processedByPath.get(log.path)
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
