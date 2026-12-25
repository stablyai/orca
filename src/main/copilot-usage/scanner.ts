import { readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { copilotSessionsHostDirs } from '../ai-vault/discovery/session-scanner-roots'
import { isFileMissing } from '../../shared/errors/errno-code'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import { visitJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import {
  createUsageWorktreeResolver,
  type UsageWorktreeResolver
} from '../usage/worktree-attribution/usage-worktree-resolver'
import { createCopilotUsageLogParser } from './copilot-usage-record-parser'
import type {
  CopilotUsageAttributedEvent,
  CopilotUsageDailyAggregate,
  CopilotUsageMetric,
  CopilotUsagePersistedFile,
  CopilotUsageSession
} from './types'

const YIELD_EVERY_FILES = 10
const STAT_BATCH_SIZE = 16
const EVENTS_FILE = 'events.jsonl'

export const copilotUsageAggregation = createUsageEventAggregation<
  CopilotUsageAttributedEvent,
  CopilotUsageMetric
>({
  metric: { empty: () => ({}), fromEvent: () => ({}), fold: () => {} },
  cloneSessionForMerge: (session) => ({
    ...session,
    locationBreakdown: session.locationBreakdown.map((entry) => ({ ...entry })),
    modelBreakdown: session.modelBreakdown.map((entry) => ({ ...entry })),
    locationModelBreakdown: session.locationModelBreakdown.map((entry) => ({ ...entry }))
  })
})

type CopilotLogInfo = { path: string; fallbackSessionId: string; mtimeMs: number; size: number }

async function yieldToEventLoop(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

/** Current CLIs write <id>/events.jsonl; early ones wrote <id>.jsonl in the same folder. */
async function listCopilotLogs(
  sessionStateDir: string,
  countedPaths: ReadonlySet<string>
): Promise<CopilotLogInfo[]> {
  let entries
  try {
    entries = await readdir(sessionStateDir, { withFileTypes: true })
  } catch (error) {
    // No folder means Copilot never ran here; any other failure must surface as a scan error.
    if (isFileMissing(error)) {
      return []
    }
    throw error
  }
  const refs = entries.flatMap((entry) => {
    if (entry.isDirectory()) {
      return [
        { path: join(sessionStateDir, entry.name, EVENTS_FILE), fallbackSessionId: entry.name }
      ]
    }
    if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      return [
        {
          path: join(sessionStateDir, entry.name),
          fallbackSessionId: basename(entry.name, '.jsonl')
        }
      ]
    }
    return []
  })
  const logs: CopilotLogInfo[] = []
  for (let start = 0; start < refs.length; start += STAT_BATCH_SIZE) {
    const infos = await Promise.all(
      refs.slice(start, start + STAT_BATCH_SIZE).map(async (ref) => {
        try {
          const fileStat = await stat(ref.path)
          return fileStat.isFile()
            ? { ...ref, mtimeMs: fileStat.mtimeMs, size: fileStat.size }
            : null
        } catch (error) {
          // A session folder can exist before its first event is written. A counted log that
          // can't be read fails the scan, so the last good totals stay instead of shrinking.
          if (isDefinitiveAbsence(error) || !countedPaths.has(ref.path)) {
            return null
          }
          throw error
        }
      })
    )
    logs.push(...infos.filter((info): info is CopilotLogInfo => info !== null))
    await yieldToEventLoop()
  }
  return logs.sort((left, right) => left.path.localeCompare(right.path))
}

/** Drop cache records an older or damaged cache wrote without projections, so they reparse. */
export function normalizeCopilotUsagePersistedFiles(
  files: CopilotUsagePersistedFile[] | undefined
): CopilotUsagePersistedFile[] {
  return (files ?? []).filter(
    (file) =>
      typeof file?.path === 'string' &&
      Array.isArray(file.sessions) &&
      Array.isArray(file.dailyAggregates)
  )
}

export async function parseCopilotUsageFile(
  log: CopilotLogInfo,
  resolveWorktree: UsageWorktreeResolver
): Promise<CopilotUsagePersistedFile> {
  const parser = createCopilotUsageLogParser(log.fallbackSessionId)
  // An unterminated last line fails to parse and is read again once the file grows.
  await visitJsonlLinesFromOffset(log.path, 0, (line) => {
    parser.consumeLine(line)
  })
  const events: CopilotUsageAttributedEvent[] = []
  for (const parsed of parser.finish()) {
    const attributed = attributeUsageEvent(parsed, resolveWorktree)
    if (attributed) {
      events.push(attributed)
    }
  }
  return {
    path: log.path,
    mtimeMs: log.mtimeMs,
    size: log.size,
    ...copilotUsageAggregation.aggregate(events)
  }
}

export async function scanCopilotUsageFiles(
  worktrees: UsageScanWorktreeRef[],
  previousProcessedFiles: CopilotUsagePersistedFile[],
  onFilesScanned?: (count: number) => void,
  sessionStateDir: string = copilotSessionsHostDirs()[0]
): Promise<{
  processedFiles: CopilotUsagePersistedFile[]
  sessions: CopilotUsageSession[]
  dailyAggregates: CopilotUsageDailyAggregate[]
}> {
  const previousByPath = new Map(previousProcessedFiles.map((file) => [file.path, file]))
  const logs = await listCopilotLogs(sessionStateDir, new Set(previousByPath.keys()))
  const resolveWorktree = await createUsageWorktreeResolver(worktrees)

  const processedFiles: CopilotUsagePersistedFile[] = []
  let parsedCount = 0
  for (const log of logs) {
    const previous = previousByPath.get(log.path)
    if (previous && previous.mtimeMs === log.mtimeMs && previous.size === log.size) {
      processedFiles.push(previous)
      continue
    }
    try {
      processedFiles.push(await parseCopilotUsageFile(log, resolveWorktree))
    } catch (error) {
      // Retry vanished or never-counted logs on the next scan; a counted log that can't be read
      // fails the scan so its earlier usage is kept.
      if (previous && !isDefinitiveAbsence(error)) {
        throw error
      }
    }
    onFilesScanned?.(1)
    parsedCount++
    if (parsedCount % YIELD_EVERY_FILES === 0) {
      await yieldToEventLoop()
    }
  }

  const sessionsById = new Map<string, CopilotUsageSession>()
  const dailyByKey = new Map<string, CopilotUsageDailyAggregate>()
  for (const processed of processedFiles) {
    copilotUsageAggregation.mergeSessions(sessionsById, processed.sessions)
    copilotUsageAggregation.mergeDailyAggregates(dailyByKey, processed.dailyAggregates)
  }
  return {
    processedFiles,
    sessions: copilotUsageAggregation.finalizeSessions(sessionsById),
    dailyAggregates: copilotUsageAggregation.sortDailyAggregates(dailyByKey)
  }
}
