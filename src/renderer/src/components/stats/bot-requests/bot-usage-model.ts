import type {
  BotUsageTurn,
  BotUsageOrigin,
  BotRequestUsage
} from '#shared/agent-usage/analytics/bot-request-usage'
import { groupedBy } from '#shared/collections/grouped-by'

export type BotUsageMode = 'request' | 'chat' | 'schedule'
type UsagePart = 'input' | 'cacheRead' | 'cacheWrite' | 'output'
export const USAGE_PARTS = ['input', 'cacheRead', 'cacheWrite', 'output'] as const
export type UsageSelection = { botId: string | null; part?: UsagePart }

export function excludedFromCoverage(turn: BotUsageTurn) {
  return turn.outcome === 'skipped' || turn.outcome === 'precheck' || turn.outcome === 'notStarted'
}

export function usageTotals(turns: readonly BotUsageTurn[]) {
  const mix = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
  let tokens = 0
  let usd = 0
  let priced = false
  let missingPrice = 0
  let retries = 0
  let measured = 0
  let skipped = 0
  let partial = 0
  for (const turn of turns) {
    if (excludedFromCoverage(turn)) {
      skipped++
      continue
    }
    if (turn.gap === 'partial') {
      partial++
    } else if (turn.usage.length) {
      measured++
    }
    for (const usage of turn.usage) {
      tokens += usage.total
      for (const field of USAGE_PARTS) {
        mix[field] += usage[field]
      }
      if (usage.estimatedUsd === null) {
        missingPrice += usage.total
      } else {
        priced = true
        usd += usage.estimatedUsd
      }
      if (turn.retry) {
        retries += usage.total
      }
    }
  }
  return {
    mix,
    tokens,
    usd: priced ? usd : null,
    missingPrice,
    retries,
    measured,
    partial,
    eligible: turns.length - skipped
  }
}

export type UsageTotals = ReturnType<typeof usageTotals>

export function botUsageGroups(turns: BotUsageTurn[], mode: BotUsageMode) {
  const groups = groupedBy(turns, (turn) =>
    mode === 'request' ? turn.requestId : mode === 'chat' ? turn.chatId : turn.automationId
  )
  return [...groups]
    .map(([id, rows]) => ({ id, rows, totals: usageTotals(rows) }))
    .sort(
      (a, b) => b.totals.tokens - a.totals.tokens || b.rows[0]!.startedAt - a.rows[0]!.startedAt
    )
}

export function botUsageRows(report: BotRequestUsage) {
  const groups = groupedBy(report.turns, (turn) => turn.botId)
  const names = new Map(report.bots.map((bot) => [bot.id, bot.name]))
  return [...groups]
    .map(([id, turns]) => ({
      id,
      name: id ? names.get(id) : undefined,
      totals: usageTotals(turns)
    }))
    .sort((a, b) => b.totals.tokens - a.totals.tokens)
}

const TRIGGERS = new Set<BotUsageOrigin>([
  'automation',
  'manual',
  'connector',
  'item',
  'maintenance'
])

/** A worker can start later and finish earlier than the turn that commissioned it. */
export function requestOutcome(turns: readonly BotUsageTurn[]): BotUsageTurn['outcome'] {
  // A schedule can move to another bot before its rerun. Only a new attempt changes the owner.
  const owner = (
    turns.findLast((turn) => turn.origin === 'automation' && !excludedFromCoverage(turn)) ??
    turns[0]
  )?.botId
  let final: BotUsageTurn | undefined
  let lastEnd = 0
  for (const turn of turns) {
    if (turn.outcome === 'running') {
      return 'running'
    }
    const end = turn.endedAt ?? turn.startedAt
    lastEnd = Math.max(lastEnd, end)
    if (
      turn.botId === owner &&
      turn.origin !== 'worker' &&
      turn.origin !== 'question' &&
      (!final || end >= (final.endedAt ?? final.startedAt))
    ) {
      final = turn
    }
  }
  // Without a result after the last worker, a finished child cannot establish delivery.
  return final && (final.endedAt ?? final.startedAt) === lastEnd ? final.outcome : 'unknown'
}

/** A clipped request or a missing measurement cannot provide a cost per completed result. */
export function completedUsage(report: BotRequestUsage) {
  const durations: number[] = []
  let tokens = 0
  if (!report.truncated) {
    for (const [id, turns] of groupedBy(report.turns, (turn) => turn.requestId)) {
      const first = turns[0]!
      if (
        !id ||
        !TRIGGERS.has(first.origin) ||
        first.retry ||
        requestOutcome(turns) !== 'success'
      ) {
        continue
      }
      // A precheck can establish the request before a later rerun does the first measured work.
      const eligible = turns.filter((turn) => !excludedFromCoverage(turn))
      const start = eligible[0]?.startedAt
      if (
        start === undefined ||
        eligible.some((turn) => turn.gap || turn.endedAt === null || !turn.usage.length)
      ) {
        continue
      }
      const end = Math.max(...eligible.map((turn) => turn.endedAt ?? 0))
      if (end >= start) {
        durations.push(end - start)
        tokens += usageTotals(eligible).tokens
      }
    }
  }
  durations.sort((a, b) => a - b)
  const count = durations.length
  const mid = Math.floor(count / 2)
  return count
    ? {
        count,
        perResult: Math.round(tokens / count),
        median: count % 2 ? durations[mid]! : (durations[mid - 1]! + durations[mid]!) / 2,
        p95: durations[Math.ceil(count * 0.95) - 1]!
      }
    : null
}

export function selectedTurns(
  turns: BotUsageTurn[],
  selection: UsageSelection | null,
  mode: BotUsageMode
) {
  if (!selection) {
    return turns
  }
  const { botId, part } = selection
  const matches = turns.filter(
    (turn) => turn.botId === botId && (!part || turn.usage.some((usage) => usage[part] > 0))
  )
  if (mode === 'chat') {
    return matches
  }
  // Keep the entire request visible, including work another bot did on its behalf.
  const requests = new Set(matches.flatMap((turn) => (turn.requestId ? [turn.requestId] : [])))
  const direct = new Set(matches)
  return turns.filter((turn) => (turn.requestId ? requests.has(turn.requestId) : direct.has(turn)))
}
