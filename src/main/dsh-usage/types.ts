export type DshUsageEvent = {
  cacheCreationTokens: number
  eventId: string | null
  ordinal: number
  timestamp: string
  model: string | null
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  totalTokens: number
}

export type DshUsageFile = {
  path: string
  mtimeMs: number
  size: number
}

export type DshUsagePersistedFile = DshUsageFile & {
  sessionId: string
  parentSession: string | null
  createdAt: number | null
  cwd: string | null
  events: DshUsageEvent[]
}
