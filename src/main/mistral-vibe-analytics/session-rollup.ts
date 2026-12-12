import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import type { UsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import type {
  MistralVibeUsageAttributedEvent,
  MistralVibeUsageMetric,
  MistralVibeUsageSession,
  MistralVibeUsageDailyAggregate,
  MistralVibeUsageParsedEvent,
  VibeSessionRollup
} from './types'
import type { VibeSessionReading } from './session-reader'
import { reconcileVibeProjection, type VibeReconciliationRow } from './ledger-baseline'
import { estimateVibeCost } from './model-pricing'
export const aggregation = createUsageEventAggregation<
  MistralVibeUsageAttributedEvent,
  MistralVibeUsageMetric
>({
  metric: {
    empty: () => ({ estimatedCostUsd: 0, unpricedTokens: 0 }),
    fromEvent: estimateVibeCost,
    fold: (target, row) => {
      target.estimatedCostUsd += row.estimatedCostUsd
      target.unpricedTokens += row.unpricedTokens
    }
  },
  cloneSessionForMerge: (session) => structuredClone(session)
})

// Equal timestamps within a turn use the cumulative token counters in the event keys.
const eventKeyOrder = new Intl.Collator('en', { numeric: true })

function priorCounts(event: MistralVibeUsageParsedEvent) {
  if (event.previousCounts) {
    return { previousCounts: event.previousCounts, cachedPriorKnown: true }
  }
  // Older ledger rows stored the cumulative input and output only in the key.
  const prefix = `${event.sessionId}:${event.turnId}:`
  const totals = event.eventKey.startsWith(prefix)
    ? /^(\d+):(\d+)$/.exec(event.eventKey.slice(prefix.length))
    : null
  const input = Number(totals?.[1])
  const output = Number(totals?.[2])
  return {
    previousCounts: {
      inputTokens: Number.isSafeInteger(input) ? Math.max(0, input - event.inputTokens) : 0,
      outputTokens: Number.isSafeInteger(output) ? Math.max(0, output - event.outputTokens) : 0,
      cachedInputTokens: 0
    },
    // Cached input is a subset of input. An observed delta covering all input starts at zero.
    cachedPriorKnown: Number.isSafeInteger(input) && input === event.inputTokens
  }
}

// Independent connections can observe intersecting cumulative ranges for the same provider turn.
function removeOverlaps(events: VibeReconciliationRow[]) {
  const observed = new Map<string, NonNullable<MistralVibeUsageParsedEvent['previousCounts']>>()
  const turns = new Map<string, VibeReconciliationRow[]>()
  for (const event of events) {
    if (!event.turnId || !event.previousCounts) {
      continue
    }
    const turn = turns.get(event.turnId) ?? []
    turn.push(event)
    turns.set(event.turnId, turn)
  }
  for (const turn of turns.values()) {
    if (turn.length < 2) {
      continue
    }
    let overlap = false
    const original = turn.map(({ inputTokens, outputTokens, cachedInputTokens }) => ({
      inputTokens,
      outputTokens,
      cachedInputTokens
    }))
    for (const key of ['inputTokens', 'outputTokens', 'cachedInputTokens'] as const) {
      const covered: { start: number; end: number }[] = []
      const ranges = turn
        .filter((event) => key !== 'cachedInputTokens' || event.cachedPriorKnown)
        .map((event) => ({
          event,
          start: event.previousCounts![key],
          end: event.previousCounts![key] + event[key]
        }))
      ranges.sort((a, b) => a.end - b.end || b.start - a.start)
      for (const { event, start, end } of ranges) {
        if (start === end) {
          continue
        }
        let mergedStart = start
        while (covered.length && covered.at(-1)!.end >= start) {
          const earlier = covered.pop()!
          const shared = earlier.end - Math.max(start, earlier.start)
          if (shared) {
            overlap = true
          }
          event[key] -= shared
          mergedStart = Math.min(mergedStart, earlier.start)
        }
        covered.push({ start: mergedStart, end })
      }
    }
    if (!overlap) {
      continue
    }
    for (const [index, event] of turn.entries()) {
      observed.set(event.eventKey, original[index])
    }
    let excess = 0
    for (const event of turn) {
      excess += Math.max(0, event.cachedInputTokens - event.inputTokens)
      event.cachedInputTokens = Math.min(event.cachedInputTokens, event.inputTokens)
      event.totalTokens = event.inputTokens + event.outputTokens
    }
    for (const event of turn) {
      if (!excess) {
        break
      }
      const assigned = Math.min(excess, event.inputTokens - event.cachedInputTokens)
      event.cachedInputTokens += assigned
      excess -= assigned
    }
  }
  return observed
}

export function aggregateVibeSession(
  projection: VibeSessionReading | undefined,
  events: MistralVibeUsageParsedEvent[],
  resolve: UsageWorktreeResolver
) {
  const sessions: MistralVibeUsageSession[] = []
  const dailyAggregates: MistralVibeUsageDailyAggregate[] = []
  const chronological = events.map((event) => ({
    ...event,
    ...priorCounts(event)
  }))
  const observed = removeOverlaps(chronological)
  chronological.sort(
    (a, b) =>
      a.timestamp.localeCompare(b.timestamp) ||
      a.previousCounts.inputTokens - b.previousCounts.inputTokens ||
      a.previousCounts.outputTokens - b.previousCounts.outputTokens ||
      eventKeyOrder.compare(a.eventKey, b.eventKey)
  )
  let reading = projection ? structuredClone(projection) : undefined
  const earliest = chronological[0]
  if (!reading && earliest) {
    reading = {
      event: { ...earliest, model: null, rates: null },
      startedAt: earliest.timestamp,
      turns: 0
    }
  }
  if (reading) {
    reconcileVibeProjection(reading.event, chronological, observed)
    reading.event.totalTokens = reading.event.inputTokens + reading.event.outputTokens
    reading.event.cachedInputTokens = Math.min(
      reading.event.inputTokens,
      reading.event.cachedInputTokens
    )
    reading.turns = Math.max(
      0,
      reading.turns - new Set(chronological.map((event) => event.turnId)).size
    )
    const event = reading.event.totalTokens > 0 ? attributeUsageEvent(reading.event, resolve) : null
    if (event) {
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
  }
  const counts = new Set<string | undefined>()
  const liveUsage = aggregation.createAccumulator()
  for (const event of chronological) {
    const attributed = attributeUsageEvent(event, resolve)
    if (attributed) {
      liveUsage.add(attributed, counts.has(event.turnId) ? 0 : 1)
      counts.add(event.turnId)
    }
  }
  const recorded = liveUsage.finalize()
  sessions.push(...recorded.sessions)
  dailyAggregates.push(...recorded.dailyAggregates)
  return mergeVibeRollups([{ sessions, dailyAggregates }])
}

export function mergeVibeRollups(
  rollups: Pick<VibeSessionRollup, 'sessions' | 'dailyAggregates'>[]
) {
  const merged = new Map<string, MistralVibeUsageSession>()
  const days = new Map<string, MistralVibeUsageDailyAggregate>()
  for (const result of rollups) {
    aggregation.mergeSessions(merged, result.sessions)
    aggregation.mergeDailyAggregates(days, result.dailyAggregates)
  }
  return {
    sessions: aggregation.finalizeSessions(merged),
    dailyAggregates: aggregation.sortDailyAggregates(days)
  }
}
