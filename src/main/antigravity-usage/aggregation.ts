import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import { conversationUsage } from './conversation-links'
import type { CachedConversation } from './conversation-sources'
import type { UsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import type { UsageAttributedEventFields } from '../usage/rollups/usage-rollup-records'
import type {
  AntigravityUsageMetric,
  AntigravityUsageSession,
  AntigravityUsageDailyAggregate
} from './types'

type Event = UsageAttributedEventFields & AntigravityUsageMetric

const rollups = createUsageEventAggregation<Event, AntigravityUsageMetric>({
  metric: {
    empty: () => ({}),
    fromEvent: (event) => (event.reasoningIncomplete ? { reasoningIncomplete: true } : {}),
    fold: (target, source) => {
      if (source.reasoningIncomplete) {
        target.reasoningIncomplete = true
      }
    }
  },
  cloneSessionForMerge: (session) => structuredClone(session)
})

// Day and project are the two filters that can split a session.
function createAccumulator() {
  const groups = new Map<string, ReturnType<typeof rollups.createAccumulator>>()
  let totalTokens = 0
  function add(event: Event) {
    // Every counter is nonnegative and bounded by the total across all days and projects.
    const next = totalTokens + event.totalTokens
    if (
      !Number.isSafeInteger(event.totalTokens) ||
      event.totalTokens <= 0 ||
      !Number.isSafeInteger(next)
    ) {
      throw new RangeError('Antigravity token usage is outside the safe integer range.')
    }
    totalTokens = next
    const key = `${event.day}:${event.projectKey}`
    let group = groups.get(key)
    if (!group) {
      group = rollups.createAccumulator()
      groups.set(key, group)
    }
    group.add(event)
  }
  function finalize() {
    const sessions: AntigravityUsageSession[] = []
    const dailyAggregates: AntigravityUsageDailyAggregate[] = []
    for (const group of groups.values()) {
      const result = group.finalize()
      for (const session of result.sessions) {
        sessions.push(session)
      }
      for (const row of result.dailyAggregates) {
        dailyAggregates.push(row)
      }
    }
    dailyAggregates.sort(
      (a, b) => a.day.localeCompare(b.day) || a.projectLabel.localeCompare(b.projectLabel)
    )
    return { sessions, dailyAggregates }
  }
  return { add, finalize }
}

export function combineSessions(parts: AntigravityUsageSession[]) {
  const bySession = new Map<string, AntigravityUsageSession>()
  rollups.mergeSessions(bySession, parts)
  return rollups.finalizeSessions(bySession)
}

export function aggregateUsage(
  sources: Iterable<CachedConversation>,
  resolver: UsageWorktreeResolver
) {
  let undated = 0
  const reportTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const accumulator = createAccumulator()
  // Only finalize after copies have supplied any missing model, time or reasoning.
  for (const { call, sessionId, cwd } of conversationUsage(sources)) {
    const { timestamp } = call
    if (!timestamp) {
      undated++
      continue
    }
    const event = attributeUsageEvent(
      {
        ...call,
        timestamp,
        sessionId,
        cwd,
        reasoningIncomplete: call.reasoningOutputTokens === null && call.outputTokens > 0,
        reasoningOutputTokens: call.reasoningOutputTokens ?? 0,
        totalTokens: call.inputTokens + call.outputTokens
      },
      resolver
    )
    if (event) {
      accumulator.add(event)
    }
  }
  return { ...accumulator.finalize(), reportTimeZone, undated }
}
