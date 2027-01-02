import type { GrokUsageTokenTotals } from '#shared/agent-usage/analytics/grok-usage-types'
export type GrokTurn = GrokUsageTokenTotals & {
  timestamp: string
  model: string | null
}

export type GrokUsagePersistedFile = {
  path: string
  mtimeMs: number
  fingerprint: string
  cwd: string | null
  turns: GrokTurn[]
}
