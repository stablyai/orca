import { readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import { createUsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import type {
  MistralVibeUsageAttributedEvent,
  MistralVibeUsageMetric,
  MistralVibeUsageSession,
  MistralVibeUsageDailyAggregate,
  MistralVibeUsagePersistedFile,
  MistralVibeUsageParsedEvent
} from './types'
import { readVibeSession, type VibeSessionReading } from './session-reader'
import { readVibeUsageLedger } from './live-usage-index'
import { vibeSessionRoot } from '../mistral-vibe/vibe-session-paths'
import {
  isVibeSourceFileError,
  VibeStoredSessionError
} from '../mistral-vibe/vibe-stored-session-error'

const aggregation = createUsageEventAggregation<
  MistralVibeUsageAttributedEvent,
  MistralVibeUsageMetric
>({
  metric: { empty: () => ({}), fromEvent: () => ({}), fold: () => {} },
  cloneSessionForMerge: (session) => structuredClone(session)
})

// Equal timestamps within a turn use the cumulative token counters in the event keys.
const eventKeyOrder = new Intl.Collator('en', { numeric: true })

function priorCounts(event: MistralVibeUsageParsedEvent) {
  if (event.previousCounts) {
    return event.previousCounts
  }
  // Older ledger rows stored the cumulative input and output only in the key.
  const prefix = `${event.sessionId}:${event.turnId}:`
  const totals = event.eventKey.startsWith(prefix)
    ? /^(\d+):(\d+)$/.exec(event.eventKey.slice(prefix.length))
    : null
  const input = Number(totals?.[1])
  const output = Number(totals?.[2])
  return {
    inputTokens: Number.isSafeInteger(input) ? Math.max(0, input - event.inputTokens) : 0,
    outputTokens: Number.isSafeInteger(output) ? Math.max(0, output - event.outputTokens) : 0,
    cachedInputTokens: 0
  }
}

function unreadableSession(error: unknown, directory: string): boolean {
  if (error instanceof SyntaxError || error instanceof VibeStoredSessionError) {
    return true
  }
  // The legacy reader also uses a scratch directory and a subprocess on this host.
  return (
    isVibeSourceFileError(error) &&
    typeof error.path === 'string' &&
    !('dest' in error) &&
    isPathInsideOrEqual(resolve(directory), resolve(error.path))
  )
}

async function sessionDirectories(home: string): Promise<string[]> {
  try {
    const root = await vibeSessionRoot(home)
    const entries = await readdir(root, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory()).map((entry) => join(root, entry.name))
  } catch (error) {
    if (isVibeSourceFileError(error)) {
      return []
    }
    throw error
  }
}

export async function scanMistralVibeUsage(
  worktrees: UsageScanWorktreeRef[],
  homes: string[],
  onFilesScanned?: (count: number) => void,
  previousFiles: MistralVibeUsagePersistedFile[] = []
) {
  const readings = new Map<string, VibeSessionReading>()
  const live = new Map<string, MistralVibeUsageParsedEvent>()
  const previous = new Map(previousFiles.map((file) => [file.path, file]))
  const processedFiles: MistralVibeUsagePersistedFile[] = []
  for (const home of new Set(homes)) {
    for (const file of await readVibeUsageLedger(home, previous, onFilesScanned)) {
      processedFiles.push(file)
      const event = file.event
      if (event) {
        const duplicate = live.get(event.eventKey)
        if (!duplicate || event.timestamp < duplicate.timestamp) {
          live.set(event.eventKey, event)
        }
      }
    }
    for (const directory of await sessionDirectories(home)) {
      let reading: VibeSessionReading | null
      try {
        reading = await readVibeSession(directory)
      } catch (error) {
        if (!unreadableSession(error, directory)) {
          throw error
        }
        reading = null
      }
      onFilesScanned?.(1)
      if (!reading) {
        continue
      }
      const previous = readings.get(reading.event.sessionId)
      if (
        !previous ||
        reading.event.timestamp > previous.event.timestamp ||
        (reading.event.timestamp === previous.event.timestamp &&
          reading.event.totalTokens > previous.event.totalTokens)
      ) {
        readings.set(reading.event.sessionId, reading)
      }
    }
  }
  const resolve = await createUsageWorktreeResolver(worktrees)
  const sessions: MistralVibeUsageSession[] = []
  const dailyAggregates: MistralVibeUsageDailyAggregate[] = []
  const chronological = [...live.values()]
    .map((event) => ({ ...event, previousCounts: priorCounts(event) }))
    .sort(
      (a, b) =>
        a.timestamp.localeCompare(b.timestamp) ||
        a.previousCounts.inputTokens - b.previousCounts.inputTokens ||
        a.previousCounts.outputTokens - b.previousCounts.outputTokens ||
        eventKeyOrder.compare(a.eventKey, b.eventKey)
    )
  const liveBySession = new Map<string, typeof chronological>()
  for (const event of chronological) {
    const rows = liveBySession.get(event.sessionId) ?? []
    if (!readings.has(event.sessionId)) {
      // The first observation still witnesses the import baseline if the projection disappears.
      readings.set(event.sessionId, {
        event: { ...event, model: null },
        startedAt: event.timestamp,
        turns: 0
      })
    }
    rows.push(event)
    liveBySession.set(event.sessionId, rows)
  }
  for (const reading of readings.values()) {
    const recorded = liveBySession.get(reading.event.sessionId) ?? []
    for (const key of ['inputTokens', 'outputTokens', 'cachedInputTokens'] as const) {
      let ledgerTotal = 0
      let historical = 0
      for (const row of recorded) {
        // Any counter excess before this delta was already spent outside the ledger.
        historical = Math.max(historical, row.previousCounts[key] - ledgerTotal)
        ledgerTotal += row[key]
      }
      reading.event[key] = Math.max(historical, reading.event[key] - ledgerTotal)
    }
    reading.event.totalTokens = reading.event.inputTokens + reading.event.outputTokens
    reading.event.cachedInputTokens = Math.min(
      reading.event.inputTokens,
      reading.event.cachedInputTokens
    )
    reading.turns = Math.max(0, reading.turns - new Set(recorded.map((event) => event.turnId)).size)
    if (reading.event.totalTokens === 0) {
      continue
    }
    const event = attributeUsageEvent(reading.event, resolve)
    if (!event) {
      continue
    }
    const result = aggregation.aggregate([event])
    for (const session of result.sessions) {
      session.firstTimestamp = reading.startedAt
      session.eventCount = reading.turns
      for (const entry of [
        ...session.modelBreakdown,
        ...session.locationBreakdown,
        ...session.locationModelBreakdown
      ]) {
        entry.eventCount = reading.turns
      }
      sessions.push(session)
    }
    for (const daily of result.dailyAggregates) {
      daily.eventCount = reading.turns
      dailyAggregates.push(daily)
    }
  }
  const counts = new Set<string>()
  const liveUsage = aggregation.createAccumulator()
  for (const event of chronological) {
    const attributed = attributeUsageEvent(event, resolve)
    if (attributed) {
      const turn = JSON.stringify([event.sessionId, event.turnId])
      liveUsage.add(attributed, counts.has(turn) ? 0 : 1)
      counts.add(turn)
    }
  }
  const recorded = liveUsage.finalize()
  sessions.push(...recorded.sessions)
  dailyAggregates.push(...recorded.dailyAggregates)
  const mergedSessions = new Map<string, MistralVibeUsageSession>()
  const mergedDaily = new Map<string, MistralVibeUsageDailyAggregate>()
  aggregation.mergeSessions(mergedSessions, sessions)
  aggregation.mergeDailyAggregates(mergedDaily, dailyAggregates)
  return {
    processedFiles,
    ledgerChanged:
      processedFiles.length !== previousFiles.length ||
      processedFiles.some((file) => previous.get(file.path) !== file),
    sessions: aggregation.finalizeSessions(mergedSessions),
    dailyAggregates: aggregation.sortDailyAggregates(mergedDaily)
  }
}
