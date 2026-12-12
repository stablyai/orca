import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import type { QwenUsageAttributedEvent, QwenUsageMetric, QwenUsageSession } from './types'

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
