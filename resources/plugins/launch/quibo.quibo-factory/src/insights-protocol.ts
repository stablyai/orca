export type InsightsTrace = {
  traceId: string
  sessionId: string | null
  startMs: number
  durationMs: number
  status: 'ok' | 'error'
  toolCalls: number
  llmCalls: number
}

export type InsightsBucket = {
  key: string
  costUsd: number
  requests: number
  inputTokens: number
  outputTokens: number
}

export type Insights = {
  sample: boolean
  configured: boolean
  error: string | null
  traces: InsightsTrace[]
  totals: {
    totalUsd: number
    requests: number
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
  }
  byDay: InsightsBucket[]
  byModel: InsightsBucket[]
  bySession: InsightsBucket[]
}
