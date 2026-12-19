import { localDay, NO_TICKET, type UsageRollup } from './usage-rollup'

/** A limit of 0 is off. */
export type BudgetLimits = {
  dayUsd: number
  dayTokens: number
  ticketUsd: number
  ticketTokens: number
}

export type BudgetAlert = {
  scope: 'day' | 'ticket'
  key: string
  metric: 'usd' | 'tokens'
  value: number
  limit: number
}

/** Soft limits: today's spend, and each ticket's spend within the usage window. */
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
      )
        .filter(([, value, limit]) => limit > 0 && value >= limit)
        .map(([metric, value, limit]) => ({ scope, key: row.key, metric, value, limit }))
    )
  )
}
