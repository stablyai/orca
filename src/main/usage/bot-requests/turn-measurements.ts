import type { BotUsageTokens } from '#shared/agent-usage/analytics/bot-request-usage'

export type UsageProvider = 'claude' | 'codex'

/** Only provider identities travel to the usage service. No paths or transcript text. */
export type TurnMeasurementQuery = {
  providerId: UsageProvider
  sessionIds: string[]
  sourceGeneration: string
  daily: [day: string, total: number][]
  from: string
  through: string
}

export type TurnMeasurement = BotUsageTokens & {
  sessionId: string
  /** Codex turn id or Claude journal message key. */
  key: string
  day: string
  model: string | null
}

export type MeasuredUsage = {
  rows: TurnMeasurement[]
  /** Selected provider sessions with additional receipts lacking a unique turn. */
  incompleteSessions?: string[]
  truncated: boolean
}

export type ProviderMeasurements = MeasuredUsage & {
  enabled: boolean
  scannedAt: number | null
  observed: number
}

export const MAX_USAGE_SESSIONS = 512
export const MAX_USAGE_ROWS = 5_000
