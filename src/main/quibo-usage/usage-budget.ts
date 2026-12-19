import { localDay, NO_TICKET, type UsageRollup } from './usage-rollup'

export type BudgetTier = { name: string; at: number }

/** No tiers means off. */
export type BudgetLimits = {
  dayUsd: BudgetTier[]
  dayTokens: BudgetTier[]
  ticketUsd: BudgetTier[]
  ticketTokens: BudgetTier[]
}

export type BudgetAlert = {
  scope: 'day' | 'ticket'
  key: string
  metric: 'usd' | 'tokens'
  value: number
  tier: BudgetTier
}

/** Reads `notice=5, high=10` or a bare `10`; unreadable entries are dropped. */
export function parseTiers(text: string): BudgetTier[] {
  return (
    text
      // A comma followed by exactly three digits separates thousands, not tiers.
      .split(/;|,(?!\d{3}(?!\d))/)
      .map((entry) => {
        const [first, second] = entry.split('=')
        const at = Number((second ?? first).replace(/[$,_\s]/g, ''))
        return { name: (second === undefined ? '' : first.trim()) || 'budget', at }
      })
      .filter((tier) => Number.isFinite(tier.at) && tier.at > 0)
      .sort((a, b) => a.at - b.at)
  )
}

/** Soft tiers: today's spend, and each ticket's spend within the usage window. */
export function budgetAlerts(
  rollup: UsageRollup,
  limits: BudgetLimits,
  today = localDay(Date.now())
): BudgetAlert[] {
  const groups = [
    {
      scope: 'day',
      rows: rollup.byDay.filter((row) => row.key === today),
      usd: limits.dayUsd,
      tokens: limits.dayTokens
    },
    {
      scope: 'ticket',
      rows: rollup.byTicket.filter((row) => row.key !== NO_TICKET),
      usd: limits.ticketUsd,
      tokens: limits.ticketTokens
    }
  ] as const
  return groups.flatMap(({ scope, rows, usd, tokens }) =>
    rows.flatMap((row) =>
      (
        [
          ['usd', row.costUsd, usd],
          ['tokens', row.total, tokens]
        ] as const
      ).flatMap(([metric, value, tiers]) => {
        // Tiers are sorted, so the last one reached is the highest.
        const tier = tiers.findLast((candidate) => value >= candidate.at)
        return tier ? [{ scope, key: row.key, metric, value, tier }] : []
      })
    )
  )
}

/**
 * Cheaper-model recommendations from `flow=model` routes. A crossed ticket names its own flow's
 * model; a crossed day lists every route, since it applies to whatever runs next.
 */
export function modelAdvice(
  alerts: BudgetAlert[],
  flows: Record<string, string>,
  routes: string
): string[] {
  const models = new Map(
    routes
      .split(/[,;]/)
      .map((entry) => entry.split('=').map((part) => part.trim()))
      .filter(([flow, model]) => flow && model)
      .map(([flow, model]) => [flow.toLowerCase(), model])
  )
  const advice = alerts.flatMap(({ scope, key }) => {
    if (scope === 'day') {
      return [...models].map(([flow, model]) => `Next ${flow} tasks: consider ${model}`)
    }
    const model = models.get(flows[key]?.toLowerCase() ?? '')
    return model ? [`Ticket ${key} (${flows[key]}): consider ${model}`] : []
  })
  return [...new Set(advice)]
}
