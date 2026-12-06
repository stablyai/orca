import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import type {
  CopilotUsageAttributedEvent,
  CopilotUsageDailyAggregate,
  CopilotUsageMetric,
  CopilotUsageSession
} from './types'

export const copilotUsageAggregation = createUsageEventAggregation<
  CopilotUsageAttributedEvent,
  CopilotUsageMetric
>({
  metric: {
    empty: () => ({
      cacheWriteTokens: 0,
      longContextInputTokens: 0,
      longContextCachedInputTokens: 0,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    }),
    fromEvent: (event) => ({
      cacheWriteTokens: event.cacheWriteTokens,
      longContextInputTokens: event.longContextInputTokens,
      longContextCachedInputTokens: event.longContextCachedInputTokens,
      longContextCacheWriteTokens: event.longContextCacheWriteTokens,
      longContextOutputTokens: event.longContextOutputTokens
    }),
    fold: (target, source) => {
      target.cacheWriteTokens += source.cacheWriteTokens
      target.longContextInputTokens += source.longContextInputTokens
      target.longContextCachedInputTokens += source.longContextCachedInputTokens
      target.longContextCacheWriteTokens += source.longContextCacheWriteTokens
      target.longContextOutputTokens += source.longContextOutputTokens
    }
  },
  cloneSessionForMerge: (session: CopilotUsageSession) => ({
    ...session,
    locationBreakdown: session.locationBreakdown.map((entry) => ({ ...entry })),
    modelBreakdown: session.modelBreakdown.map((entry) => ({ ...entry })),
    locationModelBreakdown: session.locationModelBreakdown.map((entry) => ({ ...entry }))
  })
})

export type CopilotUsageAggregation = typeof copilotUsageAggregation

export function aggregateCopilotEvents(events: CopilotUsageAttributedEvent[]): {
  sessions: CopilotUsageSession[]
  dailyAggregates: CopilotUsageDailyAggregate[]
} {
  return copilotUsageAggregation.aggregate(events)
}
