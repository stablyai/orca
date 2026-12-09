import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import { createUsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import type {
  MistralVibeUsageAttributedEvent,
  MistralVibeUsageMetric,
  MistralVibeUsageSession,
  MistralVibeUsageDailyAggregate,
  MistralVibeUsageParsedEvent
} from './types'
import { readVibeSession, type VibeSessionReading } from './session-reader'
import { readVibeLiveUsage } from './live-usage'
import { vibeSessionRoot } from '../mistral-vibe/vibe-session-paths'
import { z } from 'zod'
import { getLocalUsageDay } from '../usage/reporting/range-query/usage-calendar-range'

const aggregation = createUsageEventAggregation<
  MistralVibeUsageAttributedEvent,
  MistralVibeUsageMetric
>({
  metric: { empty: () => ({}), fromEvent: () => ({}), fold: () => {} },
  cloneSessionForMerge: (session) => structuredClone(session)
})

async function sessionDirectories(home: string): Promise<string[]> {
  const root = await vibeSessionRoot(home)
  try {
    const entries = await readdir(root, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory()).map((entry) => join(root, entry.name))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
}

export async function scanMistralVibeUsage(
  worktrees: UsageScanWorktreeRef[],
  homes: string[],
  onFilesScanned?: (count: number) => void
) {
  const readings = new Map<string, VibeSessionReading>()
  const live = new Map<string, MistralVibeUsageParsedEvent>()
  for (const home of new Set(homes)) {
    for (const event of await readVibeLiveUsage(home)) {
      live.set(event.eventKey, event)
    }
    for (const directory of await sessionDirectories(home)) {
      let reading: VibeSessionReading | null
      try {
        reading = await readVibeSession(directory)
      } catch (error) {
        // Vibe can retire a generation between reading CURRENT and its projection.
        if (
          error instanceof SyntaxError ||
          error instanceof z.ZodError ||
          (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        ) {
          continue
        }
        throw error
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
  const liveBySession = new Map<string, MistralVibeUsageParsedEvent[]>()
  for (const event of live.values()) {
    const rows = liveBySession.get(event.sessionId) ?? []
    rows.push(event)
    liveBySession.set(event.sessionId, rows)
  }
  for (const reading of readings.values()) {
    const recorded = liveBySession.get(reading.event.sessionId) ?? []
    for (const key of ['inputTokens', 'outputTokens', 'cachedInputTokens'] as const) {
      reading.event[key] = Math.max(
        0,
        reading.event[key] - recorded.reduce((sum, event) => sum + event[key], 0)
      )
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
  const turns = new Map<string, MistralVibeUsageParsedEvent>()
  for (const event of live.values()) {
    const key = JSON.stringify([
      event.sessionId,
      event.turnId,
      getLocalUsageDay(event.timestamp),
      event.model
    ])
    const previous = turns.get(key)
    if (previous) {
      for (const count of [
        'inputTokens',
        'outputTokens',
        'cachedInputTokens',
        'totalTokens'
      ] as const) {
        previous[count] += event[count]
      }
      previous.timestamp =
        previous.timestamp > event.timestamp ? previous.timestamp : event.timestamp
    } else {
      turns.set(key, { ...event, eventKey: key })
    }
  }
  const attributed = [...turns.values()].flatMap((event) => {
    const attributed = attributeUsageEvent(event, resolve)
    return attributed ? [attributed] : []
  })
  const tracked = aggregation.aggregate(attributed)
  sessions.push(...tracked.sessions)
  dailyAggregates.push(...tracked.dailyAggregates)
  const mergedSessions = new Map<string, MistralVibeUsageSession>()
  const mergedDaily = new Map<string, MistralVibeUsageDailyAggregate>()
  aggregation.mergeSessions(mergedSessions, sessions)
  aggregation.mergeDailyAggregates(mergedDaily, dailyAggregates)
  return {
    sessions: aggregation.finalizeSessions(mergedSessions),
    dailyAggregates: aggregation.sortDailyAggregates(mergedDaily)
  }
}
