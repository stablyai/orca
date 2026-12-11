import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import type {
  QwenUsageAttributedEvent,
  QwenUsageDailyAggregate,
  QwenUsageMetric,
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

type QwenUsageFileProjection = {
  sessions: QwenUsageSession[]
  dailyAggregates: QwenUsageDailyAggregate[]
}

/** Merge a resumed append onto a previously persisted file projection. */
export function mergeFileProjections(
  previous: QwenUsageFileProjection,
  appended: QwenUsageFileProjection
): QwenUsageFileProjection {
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

/** Deduplicate event keys; unstable ids get an occurrence suffix. */
export function eventKeyWithOccurrence(
  contentKey: string,
  occurrence: number,
  hasStableEventId: boolean
): string {
  return hasStableEventId ? contentKey : `${contentKey}#${occurrence}`
}
