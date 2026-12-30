import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import type { CodexLongContextTokens, CodexUsageAttributedEvent } from './types'

type CodexUsageMetric = {
  hasInferredPricing: boolean
  cacheWriteTokens: number
} & CodexLongContextTokens

export const codexUsageAggregation = createUsageEventAggregation<
  CodexUsageAttributedEvent,
  CodexUsageMetric
>({
  sessionDaily: true,
  metric: {
    empty: () => ({
      hasInferredPricing: false,
      cacheWriteTokens: 0,
      longContextInputTokens: 0,
      longContextCachedInputTokens: 0,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    }),
    fromEvent: (event) => ({
      hasInferredPricing: event.hasInferredPricing,
      cacheWriteTokens: event.cacheWriteTokens,
      longContextInputTokens: event.longContextInputTokens,
      longContextCachedInputTokens: event.longContextCachedInputTokens,
      longContextCacheWriteTokens: event.longContextCacheWriteTokens,
      longContextOutputTokens: event.longContextOutputTokens
    }),
    fold: (target, source) => {
      target.hasInferredPricing ||= source.hasInferredPricing
      target.cacheWriteTokens += source.cacheWriteTokens
      target.longContextInputTokens += source.longContextInputTokens
      target.longContextCachedInputTokens += source.longContextCachedInputTokens
      target.longContextCacheWriteTokens += source.longContextCacheWriteTokens
      target.longContextOutputTokens += source.longContextOutputTokens
    }
  },
  cloneSessionForMerge: (session) => ({
    ...session,
    locationBreakdown: session.locationBreakdown.map((entry) => ({ ...entry })),
    modelBreakdown: session.modelBreakdown.map((entry) => ({ ...entry })),
    locationModelBreakdown: session.locationModelBreakdown.map((entry) => ({ ...entry }))
  })
})
