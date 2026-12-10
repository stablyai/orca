import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import { usageDailyAggregateKey } from '../usage/rollups/usage-rollup-records'
import type {
  QwenUsageAttributedEvent,
  QwenUsageDailyAggregate,
  QwenUsageMetric,
  QwenUsagePersistedFile,
  QwenUsageSession
} from './types'

function cloneSession(session: QwenUsageSession): QwenUsageSession {
  return {
    ...session,
    locationBreakdown: session.locationBreakdown.map((entry) => ({ ...entry })),
    modelBreakdown: session.modelBreakdown.map((entry) => ({ ...entry })),
    locationModelBreakdown: session.locationModelBreakdown.map((entry) => ({ ...entry }))
  }
}

/** Shared session/daily fold used by parse and scan merge paths. */
export const qwenUsageAggregation = createUsageEventAggregation<
  QwenUsageAttributedEvent,
  QwenUsageMetric
>({
  metric: { empty: () => ({}), fromEvent: () => ({}), fold: () => {} },
  cloneSessionForMerge: cloneSession
})

const { finalizeSessions, mergeSessions, mergeDailyAggregates, sortDailyAggregates } =
  qwenUsageAggregation

/** Merge a resumed append onto a previously persisted file projection. */
export function mergeFileProjections(
  previous: QwenUsagePersistedFile,
  appended: { sessions: QwenUsageSession[]; dailyAggregates: QwenUsageDailyAggregate[] }
): { sessions: QwenUsageSession[]; dailyAggregates: QwenUsageDailyAggregate[] } {
  const sessionsById = new Map<string, QwenUsageSession>()
  mergeSessions(sessionsById, previous.sessions)
  mergeSessions(sessionsById, appended.sessions)
  const dailyByKey = new Map<string, QwenUsageDailyAggregate>()
  mergeDailyAggregates(dailyByKey, previous.dailyAggregates)
  mergeDailyAggregates(dailyByKey, appended.dailyAggregates)
  return {
    sessions: finalizeSessions(sessionsById),
    dailyAggregates: sortDailyAggregates(dailyByKey)
  }
}

type QwenUsageTokenTotals = {
  eventCount: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
}

/** False when the source row would leave the target negative, i.e. it was never folded in there. */
function subtractTokenTotals(target: QwenUsageTokenTotals, source: QwenUsageTokenTotals): boolean {
  target.eventCount -= source.eventCount
  target.inputTokens -= source.inputTokens
  target.cachedInputTokens -= source.cachedInputTokens
  target.outputTokens -= source.outputTokens
  target.reasoningOutputTokens -= source.reasoningOutputTokens
  target.totalTokens -= source.totalTokens
  return (
    target.eventCount >= 0 &&
    target.inputTokens >= 0 &&
    target.cachedInputTokens >= 0 &&
    target.outputTokens >= 0 &&
    target.reasoningOutputTokens >= 0 &&
    target.totalTokens >= 0
  )
}

function subtractBreakdown<T extends QwenUsageTokenTotals>(
  target: T[],
  source: T[],
  keyFor: (entry: T) => string
): T[] | null {
  const byKey = new Map(target.map((row) => [keyFor(row), { ...row }]))
  for (const entry of source) {
    const existing = byKey.get(keyFor(entry))
    if (!existing || !subtractTokenTotals(existing, entry)) {
      return null
    }
  }
  return [...byKey.values()].filter((row) => row.eventCount > 0 || row.totalTokens > 0)
}

export type QwenUsageFileProjection = {
  sessions: QwenUsageSession[]
  dailyAggregates: QwenUsageDailyAggregate[]
}

/**
 * Drop another shard's event contributions from a retained file projection.
 * Null when any removed row is missing or over-drawn in `base`, so callers never keep a guessed total.
 */
export function subtractFileProjections(
  base: QwenUsageFileProjection,
  toRemove: QwenUsageFileProjection
): QwenUsageFileProjection | null {
  const sessionsById = new Map(
    base.sessions.map((session) => [session.sessionId, cloneSession(session)])
  )
  for (const session of toRemove.sessions) {
    const existing = sessionsById.get(session.sessionId)
    if (!existing) {
      return null
    }
    const totals = {
      eventCount: existing.eventCount - session.eventCount,
      totalInputTokens: existing.totalInputTokens - session.totalInputTokens,
      totalCachedInputTokens: existing.totalCachedInputTokens - session.totalCachedInputTokens,
      totalOutputTokens: existing.totalOutputTokens - session.totalOutputTokens,
      totalReasoningOutputTokens:
        existing.totalReasoningOutputTokens - session.totalReasoningOutputTokens,
      totalTokens: existing.totalTokens - session.totalTokens
    }
    if (Object.values(totals).some((value) => value < 0)) {
      return null
    }
    const locationBreakdown = subtractBreakdown(
      existing.locationBreakdown,
      session.locationBreakdown,
      (entry) => entry.locationKey
    )
    const modelBreakdown = subtractBreakdown(
      existing.modelBreakdown,
      session.modelBreakdown,
      (entry) => entry.modelKey
    )
    const locationModelBreakdown = subtractBreakdown(
      existing.locationModelBreakdown,
      session.locationModelBreakdown,
      (entry) => `${entry.locationKey}\0${entry.modelKey}`
    )
    if (!locationBreakdown || !modelBreakdown || !locationModelBreakdown) {
      return null
    }
    if (totals.eventCount <= 0 && totals.totalTokens <= 0) {
      sessionsById.delete(session.sessionId)
      continue
    }
    sessionsById.set(session.sessionId, {
      ...existing,
      ...totals,
      locationBreakdown,
      modelBreakdown,
      locationModelBreakdown
    })
  }

  const dailyByKey = new Map(
    base.dailyAggregates.map((aggregate) => [usageDailyAggregateKey(aggregate), { ...aggregate }])
  )
  for (const aggregate of toRemove.dailyAggregates) {
    const key = usageDailyAggregateKey(aggregate)
    const existing = dailyByKey.get(key)
    if (!existing || !subtractTokenTotals(existing, aggregate)) {
      return null
    }
    if (existing.eventCount <= 0 && existing.totalTokens <= 0) {
      dailyByKey.delete(key)
    }
  }
  return {
    sessions: finalizeSessions(sessionsById),
    dailyAggregates: sortDailyAggregates(dailyByKey)
  }
}

/** Deduplicate event keys; unstable ids get an occurrence suffix. */
export function eventKeyWithOccurrence(
  contentKey: string,
  occurrence: number,
  hasStableEventId: boolean
): string {
  return hasStableEventId ? contentKey : `${contentKey}#${occurrence}`
}
