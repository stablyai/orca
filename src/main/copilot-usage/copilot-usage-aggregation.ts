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
    empty: () => ({ cacheWriteTokens: 0 }),
    fromEvent: (event) => ({ cacheWriteTokens: event.cacheWriteTokens }),
    fold: (target, source) => {
      target.cacheWriteTokens += source.cacheWriteTokens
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
