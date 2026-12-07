import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import type {
  QwenUsageAttributedEvent,
  QwenUsageDailyAggregate,
  QwenUsageMetric,
  QwenUsagePersistedFile,
  QwenUsageSession
} from './types'

/** Shared session/daily fold used by parse and scan merge paths. */
export const qwenUsageAggregation = createUsageEventAggregation<
  QwenUsageAttributedEvent,
  QwenUsageMetric
>({
  metric: { empty: () => ({}), fromEvent: () => ({}), fold: () => {} },
  cloneSessionForMerge: (session) => ({
    ...session,
    locationBreakdown: session.locationBreakdown.map((entry) => ({ ...entry })),
    modelBreakdown: session.modelBreakdown.map((entry) => ({ ...entry })),
    locationModelBreakdown: session.locationModelBreakdown.map((entry) => ({ ...entry }))
  })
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

/** Keep the last good projection and restore its claims after a failed reparse. */
export function retainPreviousProjection(
  filePath: string,
  previous: QwenUsagePersistedFile,
  cwdIndexFingerprint: string,
  processedByPath: Map<string, QwenUsagePersistedFile>,
  eventOwnerByKey: Map<string, string>
): void {
  const hasConflict = previous.ownedEventKeys.some((eventKey) => {
    const owner = eventOwnerByKey.get(eventKey)
    return owner !== undefined && owner !== filePath
  })
  if (hasConflict) {
    console.warn(
      '[qwen-usage] Skipping previous projection restore due to ownership conflict:',
      filePath
    )
    return
  }
  processedByPath.set(filePath, {
    ...previous,
    cwdIndexFingerprint: previous.cwdIndexFingerprint ?? cwdIndexFingerprint
  })
  for (const eventKey of previous.ownedEventKeys) {
    if (!eventOwnerByKey.has(eventKey)) {
      eventOwnerByKey.set(eventKey, filePath)
    }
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
